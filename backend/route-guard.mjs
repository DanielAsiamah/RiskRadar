import { createRouteProviderQueue } from './route-provider-queue.mjs';
import { createRouteGuardAccess, RouteGuardAccessError } from './route-guard-access.mjs';

const PRO_MONTHLY_ROUTE_SCANS = 100;
const MAX_ROUTE_POINTS = 5000;
const SUPPORTED_TRAVEL_MODES = new Set(['walking', 'driving', 'transit']);
const RISK_DISCLAIMER = 'Route Guard provides generated planning estimates for area intelligence, not guaranteed safety, live routing, or incident avoidance.';
const FREE_ROUTE_DISCLAIMER = 'Route Guard provides current area intelligence from free public map sources and RiskRadar data. It is not an emergency service and does not guarantee that a place or route is safe.';
const NOMINATIM_ENDPOINT = 'https://nominatim.openstreetmap.org/search';
const OSRM_ENDPOINTS = {
  foot: 'https://routing.openstreetmap.de/routed-foot/route/v1',
  driving: 'https://routing.openstreetmap.de/routed-car/route/v1',
};
const routeProviderQueue = createRouteProviderQueue();
const ROUTE_GUARD_USER_AGENT = process.env.ROUTE_GUARD_USER_AGENT
  || 'RiskRadar/1.0 route-guard (contact: supr3ltd@gmail.com)';

export class RouteGuardError extends Error {
  constructor(message, statusCode = 400, code = 'INVALID_ROUTE_GUARD_INPUT') {
    super(message);
    this.name = 'RouteGuardError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function stableHash(value) {
  let hash = 2166136261;
  for (const character of value) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function round(value, places = 6) {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function riskLevel(score) {
  if (score >= 76) return 'red';
  if (score >= 46) return 'amber';
  return 'low';
}

function routeRiskLevel(score) {
  if (score === null) return 'unknown';
  return riskLevel(score) === 'high' ? 'red' : riskLevel(score);
}

function validateInput(input) {
  const rawStart = String(input?.start || '').trim();
  const destination = String(input?.destination || '').trim();
  const travelMode = String(input?.travelMode || '').trim().toLowerCase();
  const entitlement = String(input?.entitlement || '').trim().toLowerCase();
  const routeScansUsed = Number(input?.routeScansUsed);
  const startCoordinates = input?.startCoordinates == null ? null : normalizeInputCoordinates(input.startCoordinates, 'startCoordinates');
  const start = rawStart || (startCoordinates ? 'Current location' : '');

  if (!start || !destination) {
    throw new RouteGuardError('Start and destination are required.');
  }
  if (!SUPPORTED_TRAVEL_MODES.has(travelMode)) {
    throw new RouteGuardError('Travel mode must be walking, driving, or transit.');
  }
  if (!Number.isInteger(routeScansUsed) || routeScansUsed < 0) {
    throw new RouteGuardError('routeScansUsed must be a non-negative integer.');
  }
  if (entitlement !== 'pro') {
    throw new RouteGuardError('Route Guard is included with RiskRadar PRO.', 403, 'PREMIUM_REQUIRED');
  }
  if (routeScansUsed >= PRO_MONTHLY_ROUTE_SCANS) {
    throw new RouteGuardError(
      'The 100 Route Guard scans included this month have been used.',
      429,
      'ROUTE_SCAN_LIMIT_REACHED',
    );
  }

  return { start, destination, travelMode, entitlement, routeScansUsed, startCoordinates };
}

function normalizeInputCoordinates(value, field) {
  const latitude = Number(value?.latitude);
  const longitude = Number(value?.longitude);
  const accuracyMetres = value?.accuracyMetres == null ? undefined : Number(value.accuracyMetres);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)
    || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180
    || accuracyMetres !== undefined && (!Number.isFinite(accuracyMetres) || accuracyMetres < 0 || accuracyMetres > 5000)) {
    throw new RouteGuardError(`${field} must include valid latitude and longitude.`);
  }
  return {
    latitude: round(latitude),
    longitude: round(longitude),
    ...(accuracyMetres === undefined ? {} : { accuracyMetres: Math.round(accuracyMetres) }),
  };
}

function buildRoutePoints(seed, start, destination) {
  const pointCount = 8;
  const origin = {
    latitude: 50.9 + (seed % 9000) / 10000,
    longitude: -2.4 + ((seed >>> 7) % 3500) / 1000,
  };
  const latitudeDelta = 0.025 + ((seed >>> 11) % 45) / 1000;
  const longitudeDelta = 0.035 + ((seed >>> 17) % 70) / 1000;
  const curveDirection = seed % 2 === 0 ? 1 : -1;

  return Array.from({ length: pointCount }, (_, index) => {
    const progress = index / (pointCount - 1);
    const curve = Math.sin(progress * Math.PI) * 0.012 * curveDirection;
    return {
      index,
      latitude: round(origin.latitude + latitudeDelta * progress + curve),
      longitude: round(origin.longitude + longitudeDelta * progress - curve / 2),
      label: index === 0 ? start : index === pointCount - 1 ? destination : `Route preview sample ${index}`,
    };
  });
}

function buildSampledRiskScores(seed, routePoints) {
  return routePoints.map((point, index) => {
    const score = 22 + ((seed >>> (index % 24)) + index * 19) % 67;
    return {
      pointIndex: point.index,
      score,
      riskLevel: riskLevel(score),
      basis: 'Generated planning-preview area-risk sample',
    };
  });
}

function buildHotzoneSections(samples) {
  const sections = [];
  let sectionStart = null;

  for (let index = 0; index <= samples.length; index += 1) {
    const sample = samples[index];
    if (sample?.score >= 60 && sectionStart === null) sectionStart = index;
    if ((!sample || sample.score < 60) && sectionStart !== null) {
      const sectionSamples = samples.slice(sectionStart, index);
      const highest = sectionSamples.reduce((current, candidate) => candidate.score > current.score ? candidate : current);
      sections.push({
        id: `hotzone-${sections.length + 1}`,
        startPointIndex: sectionStart,
        endPointIndex: index - 1,
        riskScore: highest.score,
        riskLevel: riskLevel(highest.score),
        summary: `${riskLevel(highest.score) === 'red' ? 'Higher' : 'Elevated'} planning-preview area-risk section`,
      });
      sectionStart = null;
    }
  }

  return sections;
}

function normalizePoint(value, field) {
  const numeric = (coordinate) => typeof coordinate === 'number'
    || typeof coordinate === 'string' && coordinate.trim() !== '';
  if (!numeric(value?.latitude) || !numeric(value?.longitude)) {
    throw new RouteGuardError(`${field} must include valid latitude and longitude.`, 502, 'ROUTE_PROVIDER_BAD_RESPONSE');
  }
  const latitude = Number(value?.latitude);
  const longitude = Number(value?.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)
    || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    throw new RouteGuardError(`${field} must include valid latitude and longitude.`, 502, 'ROUTE_PROVIDER_BAD_RESPONSE');
  }
  return { latitude: round(latitude), longitude: round(longitude) };
}

function normalizeRoutePoints(points) {
  if (!Array.isArray(points) || points.length < 2) {
    throw new RouteGuardError('The free route provider did not return a usable route shape.', 502, 'ROUTE_PROVIDER_BAD_RESPONSE');
  }
  if (points.length > MAX_ROUTE_POINTS) {
    throw new RouteGuardError('This route is too detailed to monitor accurately in one session. Please split it into shorter journeys.',
      422, 'ROUTE_GEOMETRY_TOO_LARGE');
  }
  // Keep provider bends for GPS projection; historical samples are a separate limit.
  return points.map((point, index) => normalizePoint(point, `routePoints[${index}]`));
}

function selectRiskSamplePoints(routePoints, maximum = 12) {
  if (routePoints.length <= maximum) return routePoints;
  return Array.from({ length: maximum }, (_, index) => {
    const sourceIndex = Math.round((index / (maximum - 1)) * (routePoints.length - 1));
    return routePoints[sourceIndex];
  });
}

function normalizeRiskSample(value, index) {
  if (typeof value?.score !== 'number' || !Number.isFinite(value.score) || value.score < 0 || value.score > 100) {
    throw new RouteGuardError(`Risk sample ${index + 1} did not include a valid score.`, 502, 'ROUTE_RISK_BAD_RESPONSE');
  }
  const score = Math.round(value.score);
  const contextLabel = sanitizeContextLabel(value?.contextLabel);
  return {
    score,
    riskLevel: routeRiskLevel(score),
    basis: String(value?.basis || 'RiskRadar route sample').trim(),
    ...(contextLabel ? { contextLabel } : {}),
    contributors: Array.isArray(value?.contributors) ? value.contributors : [],
  };
}

function sanitizeContextLabel(value) {
  const label = String(value || '').replace(/\s+/g, ' ').trim();
  if (!label) return '';
  return label.slice(0, 96);
}

function routingProfileFor(travelMode) {
  if (travelMode === 'driving') return 'driving';
  return 'foot';
}

function wait(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function routeProviderMetadata(route, travelMode, routingProfile) {
  return {
    source: route.provider || 'free-osm',
    routingMode: route.routingMode || routingProfile,
    attribution: route.attribution || 'OpenStreetMap contributors; OSRM',
    modeDisclosure: travelMode === 'transit'
      ? 'Transit routing is estimated using a walking corridor until live public-transport routing is connected.'
      : 'Route geometry is generated by free public routing infrastructure.',
  };
}

async function defaultSampleRisk() {
  throw new RouteGuardError('Route risk data is unavailable.', 503, 'ROUTE_RISK_UNAVAILABLE');
}

async function fetchJson(url, { timeoutMs = 12000 } = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': ROUTE_GUARD_USER_AGENT,
      },
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) throw new RouteGuardError(`Route provider returned HTTP ${response.status}.`, 502, 'ROUTE_PROVIDER_FAILED');
    try {
      return JSON.parse(text);
    } catch {
      throw new RouteGuardError('Route provider returned unreadable JSON.', 502, 'ROUTE_PROVIDER_BAD_RESPONSE');
    }
  } catch (error) {
    if (error instanceof RouteGuardError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new RouteGuardError('The free route provider timed out.', 504, 'ROUTE_PROVIDER_TIMEOUT');
    }
    throw new RouteGuardError('RiskRadar could not reach the free route provider.', 502, 'ROUTE_PROVIDER_FAILED');
  } finally {
    clearTimeout(timeout);
  }
}

export async function geocodeUkLocation(query) {
  const url = new URL(NOMINATIM_ENDPOINT);
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('limit', '1');
  url.searchParams.set('countrycodes', 'gb');
  url.searchParams.set('q', query);
  const results = await fetchJson(url);
  const first = Array.isArray(results) ? results[0] : null;
  if (!first) throw new RouteGuardError(`No UK route location was found for "${query}".`, 404, 'ROUTE_LOCATION_NOT_FOUND');
  return {
    query,
    label: String(first.display_name || query),
    latitude: Number(first.lat),
    longitude: Number(first.lon),
    confidence: Number(first.importance) >= 0.4 ? 'high' : 'medium',
    source: 'nominatim',
  };
}

export async function fetchFreeOsmRoute({ startPoint, destinationPoint, routingProfile }) {
  const start = normalizePoint(startPoint, 'startPoint');
  const destination = normalizePoint(destinationPoint, 'destinationPoint');
  const profile = ['driving', 'foot'].includes(routingProfile) ? routingProfile : 'foot';
  const coordinates = `${start.longitude},${start.latitude};${destination.longitude},${destination.latitude}`;
  const url = new URL(`${OSRM_ENDPOINTS[profile]}/${profile}/${coordinates}`);
  url.searchParams.set('overview', 'full');
  url.searchParams.set('geometries', 'geojson');
  url.searchParams.set('steps', 'false');
  url.searchParams.set('alternatives', 'false');
  const payload = await routeProviderQueue(() => fetchJson(url)).catch((error) => {
    if (error?.code === 'ROUTE_PROVIDER_BUSY') {
      throw new RouteGuardError(error.message, 503, error.code);
    }
    throw error;
  });
  const route = payload?.routes?.[0];
  const coordinatesList = route?.geometry?.coordinates;
  if (!Array.isArray(coordinatesList) || coordinatesList.length < 2) {
    throw new RouteGuardError('The free route provider did not return a usable route shape.', 502, 'ROUTE_PROVIDER_BAD_RESPONSE');
  }
  return {
    provider: 'free-osm',
    routingMode: profile,
    distanceMetres: Number(route.distance),
    durationSeconds: Number(route.duration),
    routePoints: normalizeRoutePoints(coordinatesList.map((coordinate) => ({
      latitude: coordinate?.[1], longitude: coordinate?.[0],
    }))),
    attribution: 'OpenStreetMap contributors; OSRM',
  };
}

function estimateDistance(seed) {
  return 1800 + (seed % 16800);
}

function estimateDurationMinutes(distanceMetres, travelMode) {
  const metresPerMinute = {
    walking: 78,
    driving: 430,
    transit: 300,
  }[travelMode];
  return Math.max(4, Math.round(distanceMetres / metresPerMinute));
}

function durationEstimateMinutes(distanceMetres, durationSeconds, travelMode) {
  const routeMinutes = Number.isFinite(durationSeconds) && durationSeconds > 0
    ? Math.round(durationSeconds / 60)
    : 0;
  const modeFloor = estimateDurationMinutes(Number.isFinite(distanceMetres) ? distanceMetres : 0, travelMode);
  if (travelMode === 'driving') return Math.max(1, routeMinutes || modeFloor);
  return Math.max(modeFloor, routeMinutes);
}

export function createMockRouteGuardScan(input) {
  const validated = validateInput(input);
  const seed = stableHash(`${validated.start}|${validated.destination}|${validated.travelMode}`.toLowerCase());
  const routePoints = buildRoutePoints(seed, validated.start, validated.destination);
  const sampledRiskScores = buildSampledRiskScores(seed, routePoints);
  const hotzoneSections = buildHotzoneSections(sampledRiskScores);
  const distanceMetres = estimateDistance(seed);
  const averageRisk = Math.round(sampledRiskScores.reduce((sum, sample) => sum + sample.score, 0) / sampledRiskScores.length);
  const maximumRisk = Math.max(...sampledRiskScores.map((sample) => sample.score));
  const overallScore = Math.round(averageRisk * 0.7 + maximumRisk * 0.3);

  return {
    provider: 'mock',
    googleRequestMade: false,
    start: validated.start,
    destination: validated.destination,
    travelMode: validated.travelMode,
    routePoints,
    distanceEstimate: {
      metres: distanceMetres,
      kilometres: round(distanceMetres / 1000, 1),
    },
    durationEstimate: {
      minutes: estimateDurationMinutes(distanceMetres, validated.travelMode),
    },
    sampledRiskScores,
    hotzoneSections,
    overallRiskScore: overallScore,
    overallRiskLevel: riskLevel(overallScore),
    usage: {
      entitlement: 'pro',
      includedMonthlyScans: PRO_MONTHLY_ROUTE_SCANS,
      usedBefore: validated.routeScansUsed,
      usedAfter: validated.routeScansUsed + 1,
      remaining: PRO_MONTHLY_ROUTE_SCANS - validated.routeScansUsed - 1,
      period: 'calendar-month',
    },
    googleCostEstimate: {
      currency: 'USD',
      estimatedRequests: 1,
      estimatedCostUsd: 0.01,
      note: 'Planning estimate for a future provider integration only; no Google request was made.',
    },
    disclaimer: RISK_DISCLAIMER,
  };
}

export async function createFreeRouteGuardScan(input, {
  geocodeLocation = geocodeUkLocation,
  fetchRoute = fetchFreeOsmRoute,
  sampleRisk = defaultSampleRisk,
} = {}) {
  const validated = validateInput(input);
  let startLocation;
  let destinationLocation;
  if (validated.startCoordinates) {
    startLocation = {
      query: validated.start,
      label: 'Current location',
      latitude: validated.startCoordinates.latitude,
      longitude: validated.startCoordinates.longitude,
      accuracyMetres: validated.startCoordinates.accuracyMetres,
      confidence: validated.startCoordinates.accuracyMetres == null || validated.startCoordinates.accuracyMetres <= 100 ? 'high' : 'medium',
      source: 'device-location',
    };
    destinationLocation = await geocodeLocation(validated.destination);
  } else if (geocodeLocation === geocodeUkLocation) {
    startLocation = await geocodeLocation(validated.start);
    await wait(1100);
    destinationLocation = await geocodeLocation(validated.destination);
  } else {
    [startLocation, destinationLocation] = await Promise.all([
      geocodeLocation(validated.start),
      geocodeLocation(validated.destination),
    ]);
  }
  const startPoint = normalizePoint(startLocation, 'start geocode result');
  const destinationPoint = normalizePoint(destinationLocation, 'destination geocode result');
  const routingProfile = routingProfileFor(validated.travelMode);
  const route = await fetchRoute({
    startPoint,
    destinationPoint,
    travelMode: validated.travelMode,
    routingProfile,
  });
  const routePoints = normalizeRoutePoints(route.routePoints);
  const riskPoints = selectRiskSamplePoints(routePoints);
  const sampledRiskScores = await Promise.all(riskPoints.map(async (point, index) => {
    let risk;
    try {
      risk = normalizeRiskSample(await sampleRisk(point, index), index);
    } catch {
      risk = {
        score: null,
        riskLevel: 'unknown',
        basis: 'RiskRadar sample temporarily unavailable; route geometry is still shown.',
        contributors: [],
      };
    }
    return {
      pointIndex: index,
      latitude: point.latitude,
      longitude: point.longitude,
      score: risk.score,
      riskLevel: risk.riskLevel,
      basis: risk.basis,
      ...(risk.contextLabel ? { contextLabel: risk.contextLabel } : {}),
      contributors: risk.contributors,
    };
  }));
  const hotzoneSections = buildHotzoneSections(sampledRiskScores);
  const distanceMetres = Number(route.distanceMetres);
  const durationSeconds = Number(route.durationSeconds);
  const averageRisk = Math.round(sampledRiskScores.reduce((sum, sample) => sum + sample.score, 0) / sampledRiskScores.length);
  const maximumRisk = Math.max(...sampledRiskScores.map((sample) => sample.score));
  const overallScore = sampledRiskScores.some((sample) => sample.score === null)
    ? null : Math.round(averageRisk * 0.7 + maximumRisk * 0.3);

  return {
    provider: 'free-osm',
    googleRequestMade: false,
    start: validated.start,
    destination: validated.destination,
    travelMode: validated.travelMode,
    geocoded: {
      start: {
        ...startPoint,
        label: String(startLocation.label || validated.start),
        confidence: startLocation.confidence || 'medium',
        source: startLocation.source || 'unknown',
        ...(startLocation.accuracyMetres == null ? {} : { accuracyMetres: startLocation.accuracyMetres }),
      },
      destination: { ...destinationPoint, label: String(destinationLocation.label || validated.destination), confidence: destinationLocation.confidence || 'medium', source: destinationLocation.source || 'unknown' },
    },
    routeProvider: routeProviderMetadata(route, validated.travelMode, routingProfile),
    routePoints: routePoints.map((point, index) => ({
      index,
      latitude: point.latitude,
      longitude: point.longitude,
      label: index === 0 ? validated.start : index === routePoints.length - 1 ? validated.destination : `Route point ${index + 1}`,
    })),
    distanceEstimate: {
      metres: Number.isFinite(distanceMetres) && distanceMetres > 0 ? Math.round(distanceMetres) : 0,
      kilometres: Number.isFinite(distanceMetres) && distanceMetres > 0 ? round(distanceMetres / 1000, 1) : 0,
    },
    durationEstimate: {
      minutes: durationEstimateMinutes(distanceMetres, durationSeconds, validated.travelMode),
    },
    sampledRiskScores,
    hotzoneSections,
    overallRiskScore: overallScore,
    overallRiskLevel: routeRiskLevel(overallScore),
    usage: {
      entitlement: 'pro',
      includedMonthlyScans: PRO_MONTHLY_ROUTE_SCANS,
      usedBefore: validated.routeScansUsed,
      usedAfter: validated.routeScansUsed + 1,
      remaining: PRO_MONTHLY_ROUTE_SCANS - validated.routeScansUsed - 1,
      period: 'calendar-month',
    },
    googleCostEstimate: {
      currency: 'USD',
      estimatedRequests: 0,
      estimatedCostUsd: 0,
      note: 'No Google request was made. This scan used free backend routing sources.',
    },
    disclaimer: FREE_ROUTE_DISCLAIMER,
  };
}

export function createRouteGuardStatus({ provider = process.env.ROUTE_PROVIDER || 'free-osm', access = { localDevelopment: false, subscriptionConfigured: false } } = {}) {
  const selectedProvider = String(provider || 'free-osm').trim().toLowerCase();
  const normalizedProvider = ['free-osm', 'osm', 'free'].includes(selectedProvider)
    ? 'free-osm'
    : selectedProvider === 'mock'
      ? 'mock'
      : 'unavailable';
  const googleConfigured = Boolean(String(process.env.GOOGLE_MAPS_API_KEY || '').trim());

  return {
    ready: normalizedProvider === 'mock' || normalizedProvider === 'free-osm',
    provider: normalizedProvider,
    access,
    usage: {
      entitlement: 'pro',
      includedMonthlyScans: PRO_MONTHLY_ROUTE_SCANS,
      period: 'calendar-month',
    },
    google: {
      required: false,
      configured: googleConfigured,
      requestMadeByStatus: false,
      note: normalizedProvider === 'free-osm'
        ? 'Route Guard is using free backend routing sources. Google billing is not required for this release.'
        : 'Route Guard can run in deterministic mock mode without Google billing.',
    },
    supabase: {
      requiredForRouteScan: !access.localDevelopment,
      note: access.localDevelopment
        ? 'Local development access is enabled on this computer. No subscription is granted.'
        : 'Route scans require a verified account and active subscription.',
    },
    disclaimer: FREE_ROUTE_DISCLAIMER,
  };
}

async function readJsonBody(request, maxBytes = 32 * 1024) {
  let body = '';
  for await (const chunk of request) {
    body += chunk.toString('utf8');
    if (Buffer.byteLength(body) > maxBytes) {
      throw new RouteGuardError('Route Guard request body is too large.');
    }
  }

  try {
    return body ? JSON.parse(body) : {};
  } catch {
    throw new RouteGuardError('Route Guard request body must be valid JSON.');
  }
}

function defaultSendJson(_request, response, statusCode, payload) {
  response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(payload));
}

export function createRouteGuardRouteHandler({
  provider = process.env.ROUTE_PROVIDER || 'free-osm',
  sendJson = defaultSendJson,
  geocodeLocation,
  fetchRoute,
  sampleRisk,
  getLiveDataStatus,
  access = createRouteGuardAccess(),
} = {}) {
  const respond = (request, response, status, payload) => sendJson(request, response, status, payload, { 'Cache-Control': 'no-store' });
  return {
    async handle(request, response, url) {
      if (request.method === 'GET' && url.pathname === '/api/route-guard/status') {
        respond(request, response, 200, createRouteGuardStatus({ provider, access: access.describe(request) }));
        return true;
      }

      if (request.method !== 'POST' || url.pathname !== '/api/route-guard') return false;

      try {
        const selectedProvider = String(provider).trim().toLowerCase();
        const granted = await access.authorize(request);
        const input = await readJsonBody(request);
        if (!input || typeof input !== 'object' || Array.isArray(input)) {
          throw new RouteGuardError('Route Guard request body must be a JSON object.');
        }
        const body = { ...input, entitlement: 'pro', routeScansUsed: granted.mode === 'local-development' ? 0 : input.routeScansUsed };
        const publicAccess = { mode: granted.mode };
        if (selectedProvider === 'mock') {
          respond(request, response, 200, { ...createMockRouteGuardScan(body), access: publicAccess });
          return true;
        }
        if (['free-osm', 'osm', 'free'].includes(selectedProvider)) {
          try {
            const scan = await createFreeRouteGuardScan(body, { geocodeLocation, fetchRoute, sampleRisk });
            let liveData;
            try { liveData = await getLiveDataStatus?.(); } catch { /* Keep the route usable while reporting unavailable live coverage. */ }
            liveData ??= { checkedAt: new Date().toISOString(), scope: 'source-network', status: 'unavailable', sources: [] };
            respond(request, response, 200, { ...scan, liveData, access: publicAccess });
          } catch (error) {
            if (error instanceof RouteGuardError) throw error;
            throw new RouteGuardError('The route provider is unavailable. Please retry shortly.', 502, 'ROUTE_PROVIDER_FAILED');
          }
          return true;
        }
        {
          throw new RouteGuardError(
            'Only mock and free-osm Route Guard providers are enabled in this release.',
            503,
            'ROUTE_PROVIDER_UNAVAILABLE',
          );
        }
      } catch (error) {
        const routeError = error instanceof RouteGuardError || error instanceof RouteGuardAccessError
          ? error
          : new RouteGuardError('Route Guard could not build this route.', 500, 'ROUTE_GUARD_FAILED');
        respond(request, response, routeError.statusCode, {
          error: routeError.message,
          code: routeError.code,
        });
      }
      return true;
    },
  };
}

export const routeGuardConfig = Object.freeze({
  defaultProvider: 'free-osm',
  proMonthlyRouteScans: PRO_MONTHLY_ROUTE_SCANS,
  supportedTravelModes: Object.freeze([...SUPPORTED_TRAVEL_MODES]),
});
