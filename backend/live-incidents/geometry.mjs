const EARTH_RADIUS_METRES = 6_371_008.8;
const DEFAULT_MAX_COORDINATE_PAIRS = 20_000;

function toRadians(value) {
  return value * Math.PI / 180;
}

function normalizePointInput(value, label = 'coordinate') {
  let pair = value;
  if (typeof pair === 'string') {
    pair = pair.trim().split(/\s+/).map(Number);
  }
  if (!Array.isArray(pair) || pair.length !== 2) {
    throw new TypeError(`${label} must contain longitude and latitude`);
  }

  const [longitude, latitude] = pair;
  if (typeof longitude !== 'number' || typeof latitude !== 'number'
    || !Number.isFinite(longitude) || !Number.isFinite(latitude)) {
    throw new TypeError(`${label} values must be finite numbers`);
  }
  if (longitude < -180 || longitude > 180) {
    throw new RangeError(`${label} longitude must be between -180 and 180`);
  }
  if (latitude < -90 || latitude > 90) {
    throw new RangeError(`${label} latitude must be between -90 and 90`);
  }
  return [longitude, latitude];
}

function normalizeQueryPoint(point) {
  if (!point || typeof point !== 'object') {
    throw new TypeError('point must contain latitude and longitude');
  }
  const [longitude, latitude] = normalizePointInput(
    [point.longitude, point.latitude],
    'point',
  );
  return { latitude, longitude };
}

function coordinatesEqual(left, right) {
  return left[0] === right[0] && left[1] === right[1];
}

function coordinateCounter(limit) {
  let count = 0;
  return () => {
    count += 1;
    if (count > limit) {
      throw new RangeError(`geometry cannot contain more than ${limit.toLocaleString('en-GB')} coordinate pairs`);
    }
  };
}

export function normalizeGeoJsonGeometry(value, options = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('geometry must be a GeoJSON object');
  }
  const maxCoordinatePairs = options.maxCoordinatePairs ?? DEFAULT_MAX_COORDINATE_PAIRS;
  if (!Number.isInteger(maxCoordinatePairs) || maxCoordinatePairs < 1 || maxCoordinatePairs > DEFAULT_MAX_COORDINATE_PAIRS) {
    throw new RangeError(`maxCoordinatePairs must be between 1 and ${DEFAULT_MAX_COORDINATE_PAIRS}`);
  }
  const countCoordinate = coordinateCounter(maxCoordinatePairs);
  const normalizeCoordinate = (coordinate, label) => {
    const normalized = normalizePointInput(coordinate, label);
    countCoordinate();
    return normalized;
  };

  if (value.type === 'Point') {
    return Object.freeze({
      type: 'Point',
      coordinates: Object.freeze(normalizeCoordinate(value.coordinates, 'Point coordinate')),
    });
  }

  if (value.type === 'LineString') {
    if (!Array.isArray(value.coordinates) || value.coordinates.length < 2) {
      throw new TypeError('LineString coordinates must contain at least two points');
    }
    const coordinates = value.coordinates.map((coordinate, index) => Object.freeze(
      normalizeCoordinate(coordinate, `LineString coordinate ${index}`),
    ));
    return Object.freeze({ type: 'LineString', coordinates: Object.freeze(coordinates) });
  }

  if (value.type === 'Polygon') {
    if (!Array.isArray(value.coordinates) || value.coordinates.length === 0) {
      throw new TypeError('Polygon coordinates must contain at least one ring');
    }
    const coordinates = value.coordinates.map((ring, ringIndex) => {
      if (!Array.isArray(ring) || ring.length < 4) {
        throw new TypeError(`Polygon ring ${ringIndex} must contain at least four points`);
      }
      const normalizedRing = ring.map((coordinate, coordinateIndex) => Object.freeze(
        normalizeCoordinate(coordinate, `Polygon ring ${ringIndex} coordinate ${coordinateIndex}`),
      ));
      if (!coordinatesEqual(normalizedRing[0], normalizedRing[normalizedRing.length - 1])) {
        throw new TypeError(`Polygon ring ${ringIndex} must be closed`);
      }
      return Object.freeze(normalizedRing);
    });
    return Object.freeze({ type: 'Polygon', coordinates: Object.freeze(coordinates) });
  }

  if (value.type === 'MultiPolygon') {
    if (!Array.isArray(value.coordinates) || value.coordinates.length === 0) {
      throw new TypeError('MultiPolygon coordinates must contain at least one polygon');
    }
    const coordinates = value.coordinates.map((polygon, polygonIndex) => {
      if (!Array.isArray(polygon) || polygon.length === 0) {
        throw new TypeError(`MultiPolygon ${polygonIndex} must contain at least one ring`);
      }
      return Object.freeze(polygon.map((ring, ringIndex) => {
        if (!Array.isArray(ring) || ring.length < 4) {
          throw new TypeError(`MultiPolygon ${polygonIndex} ring ${ringIndex} must contain at least four points`);
        }
        const normalizedRing = ring.map((coordinate, coordinateIndex) => Object.freeze(
          normalizeCoordinate(coordinate, `MultiPolygon ${polygonIndex} ring ${ringIndex} coordinate ${coordinateIndex}`),
        ));
        if (!coordinatesEqual(normalizedRing[0], normalizedRing[normalizedRing.length - 1])) {
          throw new TypeError(`MultiPolygon ${polygonIndex} ring ${ringIndex} must be closed`);
        }
        return Object.freeze(normalizedRing);
      }));
    });
    return Object.freeze({ type: 'MultiPolygon', coordinates: Object.freeze(coordinates) });
  }

  throw new TypeError(`Unsupported geometry type: ${String(value.type)}`);
}

function roundCoordinate(value) {
  return Number(value.toFixed(12));
}

function polygonRingCentroid(ring) {
  // Translating near the origin avoids cancellation when a small UK polygon
  // is represented by comparatively large longitude/latitude values.
  const [originLongitude, originLatitude] = ring[0];
  let twiceArea = 0;
  let longitudeSum = 0;
  let latitudeSum = 0;
  for (let index = 0; index < ring.length - 1; index += 1) {
    const leftLongitude = ring[index][0] - originLongitude;
    const leftLatitude = ring[index][1] - originLatitude;
    const rightLongitude = ring[index + 1][0] - originLongitude;
    const rightLatitude = ring[index + 1][1] - originLatitude;
    const cross = leftLongitude * rightLatitude - rightLongitude * leftLatitude;
    twiceArea += cross;
    longitudeSum += (leftLongitude + rightLongitude) * cross;
    latitudeSum += (leftLatitude + rightLatitude) * cross;
  }
  if (Math.abs(twiceArea) < Number.EPSILON) {
    const unique = ring.slice(0, -1);
    return {
      longitude: unique.reduce((sum, coordinate) => sum + coordinate[0], 0) / unique.length,
      latitude: unique.reduce((sum, coordinate) => sum + coordinate[1], 0) / unique.length,
    };
  }
  return {
    longitude: originLongitude + longitudeSum / (3 * twiceArea),
    latitude: originLatitude + latitudeSum / (3 * twiceArea),
  };
}

export function centroidForGeometry(geometry) {
  const normalized = normalizeGeoJsonGeometry(geometry);
  if (normalized.type === 'Point') {
    return Object.freeze({
      latitude: normalized.coordinates[1],
      longitude: normalized.coordinates[0],
    });
  }

  let centroid;
  if (normalized.type === 'LineString') {
    centroid = {
      longitude: normalized.coordinates.reduce((sum, coordinate) => sum + coordinate[0], 0) / normalized.coordinates.length,
      latitude: normalized.coordinates.reduce((sum, coordinate) => sum + coordinate[1], 0) / normalized.coordinates.length,
    };
  } else if (normalized.type === 'Polygon') {
    centroid = polygonRingCentroid(normalized.coordinates[0]);
  } else {
    const centroids = normalized.coordinates.map((polygon) => polygonRingCentroid(polygon[0]));
    centroid = {
      longitude: centroids.reduce((sum, item) => sum + item.longitude, 0) / centroids.length,
      latitude: centroids.reduce((sum, item) => sum + item.latitude, 0) / centroids.length,
    };
  }
  return Object.freeze({
    latitude: roundCoordinate(centroid.latitude),
    longitude: roundCoordinate(centroid.longitude),
  });
}

function haversineDistanceMetres(left, right) {
  const latitudeDelta = toRadians(right.latitude - left.latitude);
  const longitudeDelta = toRadians(right.longitude - left.longitude);
  const leftLatitude = toRadians(left.latitude);
  const rightLatitude = toRadians(right.latitude);
  const haversine = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(leftLatitude) * Math.cos(rightLatitude) * Math.sin(longitudeDelta / 2) ** 2;
  return 2 * EARTH_RADIUS_METRES * Math.asin(Math.min(1, Math.sqrt(haversine)));
}

function nearestSegmentDistanceMetres(point, startCoordinate, endCoordinate) {
  const referenceLatitude = toRadians(point.latitude);
  const project = ([longitude, latitude]) => ({
    x: toRadians(longitude - point.longitude) * Math.cos(referenceLatitude) * EARTH_RADIUS_METRES,
    y: toRadians(latitude - point.latitude) * EARTH_RADIUS_METRES,
  });
  const start = project(startCoordinate);
  const end = project(endCoordinate);
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const lengthSquared = deltaX ** 2 + deltaY ** 2;
  if (lengthSquared === 0) {
    return Math.hypot(start.x, start.y);
  }
  const projection = Math.max(0, Math.min(1, -(start.x * deltaX + start.y * deltaY) / lengthSquared));
  return Math.hypot(start.x + projection * deltaX, start.y + projection * deltaY);
}

function pointOnRingBoundary(point, ring) {
  for (let index = 0; index < ring.length - 1; index += 1) {
    if (nearestSegmentDistanceMetres(point, ring[index], ring[index + 1]) < 0.001) {
      return true;
    }
  }
  return false;
}

function pointInsideRing(point, ring) {
  if (pointOnRingBoundary(point, ring)) return true;
  let inside = false;
  for (let current = 0, previous = ring.length - 1; current < ring.length; previous = current, current += 1) {
    const [currentLongitude, currentLatitude] = ring[current];
    const [previousLongitude, previousLatitude] = ring[previous];
    const crosses = (currentLatitude > point.latitude) !== (previousLatitude > point.latitude)
      && point.longitude < (previousLongitude - currentLongitude)
        * (point.latitude - currentLatitude) / (previousLatitude - currentLatitude)
        + currentLongitude;
    if (crosses) inside = !inside;
  }
  return inside;
}

function distanceToLineMetres(point, coordinates) {
  let nearest = Number.POSITIVE_INFINITY;
  for (let index = 0; index < coordinates.length - 1; index += 1) {
    nearest = Math.min(nearest, nearestSegmentDistanceMetres(point, coordinates[index], coordinates[index + 1]));
  }
  return nearest;
}

export function distanceToGeometryMetres(pointValue, geometryValue) {
  const point = normalizeQueryPoint(pointValue);
  const geometry = normalizeGeoJsonGeometry(geometryValue);
  if (geometry.type === 'Point') {
    return haversineDistanceMetres(point, {
      latitude: geometry.coordinates[1],
      longitude: geometry.coordinates[0],
    });
  }
  if (geometry.type === 'LineString') {
    return distanceToLineMetres(point, geometry.coordinates);
  }

  if (geometry.type === 'MultiPolygon') {
    for (const polygon of geometry.coordinates) {
      const insideOuterRing = pointInsideRing(point, polygon[0]);
      const insideHole = polygon.slice(1).some((ring) => pointInsideRing(point, ring));
      if (insideOuterRing && !insideHole) return 0;
    }
    return Math.min(...geometry.coordinates.flatMap((polygon) => polygon.map((ring) => distanceToLineMetres(point, ring))));
  }

  const insideOuterRing = pointInsideRing(point, geometry.coordinates[0]);
  const insideHole = geometry.coordinates.slice(1).some((ring) => pointInsideRing(point, ring));
  if (insideOuterRing && !insideHole) return 0;
  return Math.min(...geometry.coordinates.map((ring) => distanceToLineMetres(point, ring)));
}

const MAX_ROUTE_POINTS = 5_000;
const MAX_ROUTE_GEOMETRY_WORK_UNITS = 1_000_000;
const MAX_ROUTE_IMPACT_SECTIONS = 100;
const ROUTE_BUDGET_MARKER = Symbol('route-geometry-budget');

export class RouteGeometryBudgetExceededError extends RangeError {}

export function createRouteGeometryBudget(maxWorkUnits = MAX_ROUTE_GEOMETRY_WORK_UNITS) {
  if (!Number.isInteger(maxWorkUnits) || maxWorkUnits < 1 || maxWorkUnits > MAX_ROUTE_GEOMETRY_WORK_UNITS) {
    throw new RangeError(`maxWorkUnits must be an integer from 1 to ${MAX_ROUTE_GEOMETRY_WORK_UNITS.toLocaleString('en-GB')}`);
  }
  return { [ROUTE_BUDGET_MARKER]: true, maxWorkUnits, remaining: maxWorkUnits };
}

function consumeRouteGeometryWork(budget, units) {
  if (!budget?.[ROUTE_BUDGET_MARKER] || !Number.isInteger(budget.maxWorkUnits)
    || !Number.isInteger(budget.remaining) || budget.remaining < 0 || budget.remaining > budget.maxWorkUnits) {
    throw new TypeError('route geometry budget is invalid');
  }
  if (!Number.isInteger(units) || units < 0) throw new TypeError('route geometry work units must be a non-negative integer');
  if (units > budget.remaining) {
    budget.remaining = 0;
    throw new RouteGeometryBudgetExceededError(
      `route incident scan cannot require more than ${budget.maxWorkUnits.toLocaleString('en-GB')} work units`,
    );
  }
  budget.remaining -= units;
}

function normalizeRoute(routePoints) {
  if (!Array.isArray(routePoints) || routePoints.length < 2) {
    throw new TypeError('routePoints must contain at least two points');
  }
  if (routePoints.length > MAX_ROUTE_POINTS) {
    throw new RangeError('routePoints cannot contain more than 5,000 points');
  }
  return routePoints.map((point, index) => {
    try { return normalizeQueryPoint(point); } catch {
      throw new TypeError(`routePoints[${index}] must contain finite latitude and longitude`);
    }
  });
}

function projectedCoordinate(coordinate, origin, referenceLatitude) {
  return {
    x: toRadians(coordinate[0] - origin[0]) * Math.cos(referenceLatitude) * EARTH_RADIUS_METRES,
    y: toRadians(coordinate[1] - origin[1]) * EARTH_RADIUS_METRES,
  };
}

function pointToSegment(point, start, end) {
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const lengthSquared = deltaX ** 2 + deltaY ** 2;
  const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1,
    ((point.x - start.x) * deltaX + (point.y - start.y) * deltaY) / lengthSquared));
  return { t, distance: Math.hypot(point.x - (start.x + t * deltaX), point.y - (start.y + t * deltaY)) };
}

function closestPointToRouteSegment(routeStart, routeEnd, coordinate) {
  const referenceLatitude = toRadians((routeStart[1] + routeEnd[1] + coordinate[1]) / 3);
  const origin = routeStart;
  const start = { x: 0, y: 0 };
  const end = projectedCoordinate(routeEnd, origin, referenceLatitude);
  const point = projectedCoordinate(coordinate, origin, referenceLatitude);
  const result = pointToSegment(point, start, end);
  return { routeT: result.t, distance: result.distance };
}

function cross(left, right) {
  return left.x * right.y - left.y * right.x;
}

function closestRouteToGeometrySegment(routeStart, routeEnd, geometryStart, geometryEnd) {
  const referenceLatitude = toRadians((routeStart[1] + routeEnd[1] + geometryStart[1] + geometryEnd[1]) / 4);
  const origin = routeStart;
  const a = { x: 0, y: 0 };
  const b = projectedCoordinate(routeEnd, origin, referenceLatitude);
  const c = projectedCoordinate(geometryStart, origin, referenceLatitude);
  const d = projectedCoordinate(geometryEnd, origin, referenceLatitude);
  const routeDelta = { x: b.x - a.x, y: b.y - a.y };
  const geometryDelta = { x: d.x - c.x, y: d.y - c.y };
  const denominator = cross(routeDelta, geometryDelta);
  if (Math.abs(denominator) > 1e-9) {
    const offset = { x: c.x - a.x, y: c.y - a.y };
    const routeT = cross(offset, geometryDelta) / denominator;
    const geometryT = cross(offset, routeDelta) / denominator;
    if (routeT >= 0 && routeT <= 1 && geometryT >= 0 && geometryT <= 1) {
      return { routeT, distance: 0 };
    }
  }

  const candidates = [
    { ...pointToSegment(c, a, b), endpoint: 'geometry' },
    { ...pointToSegment(d, a, b), endpoint: 'geometry' },
    { ...pointToSegment(a, c, d), endpoint: 'route-start' },
    { ...pointToSegment(b, c, d), endpoint: 'route-end' },
  ].map((candidate) => ({
    routeT: candidate.endpoint === 'route-start' ? 0 : candidate.endpoint === 'route-end' ? 1 : candidate.t,
    distance: candidate.distance,
  }));
  return candidates.sort((left, right) => left.distance - right.distance || left.routeT - right.routeT)[0];
}

function quadraticRanges(distanceSquaredAt, radiusSquared, from = 0, to = 1) {
  if (to < from) return [];
  if (Math.abs(to - from) < 1e-12) {
    return distanceSquaredAt(from) <= radiusSquared ? [[from, to]] : [];
  }
  const midpoint = (from + to) / 2;
  const f0 = distanceSquaredAt(from) - radiusSquared;
  const fHalf = distanceSquaredAt(midpoint) - radiusSquared;
  const f1 = distanceSquaredAt(to) - radiusSquared;
  const a = 2 * (f1 + f0 - 2 * fHalf);
  const b = f1 - f0 - a;
  const c = f0;
  const roots = [];
  if (Math.abs(a) < 1e-9) {
    if (Math.abs(b) >= 1e-9) roots.push(-c / b);
  } else {
    const discriminant = b ** 2 - 4 * a * c;
    if (discriminant >= 0) {
      const root = Math.sqrt(discriminant);
      roots.push((-b - root) / (2 * a), (-b + root) / (2 * a));
    }
  }
  const points = [0, 1, ...roots.filter((value) => value > 0 && value < 1)]
    .sort((left, right) => left - right);
  const ranges = [];
  for (let index = 0; index < points.length - 1; index += 1) {
    const left = points[index];
    const right = points[index + 1];
    if (distanceSquaredAt(from + ((left + right) / 2) * (to - from)) <= radiusSquared + 1e-6) {
      ranges.push([from + left * (to - from), from + right * (to - from)]);
    }
  }
  for (const root of roots.filter((value) => value >= 0 && value <= 1)) {
    const routeT = from + root * (to - from);
    if (distanceSquaredAt(routeT) <= radiusSquared + 1e-6
      && !ranges.some(([left, right]) => routeT >= left - 1e-9 && routeT <= right + 1e-9)) {
      ranges.push([routeT, routeT]);
    }
  }
  return ranges;
}

function affectedRangesForPoint(routeStart, routeEnd, coordinate, radiusMetres) {
  const referenceLatitude = toRadians((routeStart[1] + routeEnd[1] + coordinate[1]) / 3);
  const origin = routeStart;
  const end = projectedCoordinate(routeEnd, origin, referenceLatitude);
  const point = projectedCoordinate(coordinate, origin, referenceLatitude);
  return quadraticRanges((t) => (end.x * t - point.x) ** 2 + (end.y * t - point.y) ** 2, radiusMetres ** 2);
}

function affectedRangesForSegments(routeStart, routeEnd, geometryStart, geometryEnd, radiusMetres) {
  const referenceLatitude = toRadians((routeStart[1] + routeEnd[1] + geometryStart[1] + geometryEnd[1]) / 4);
  const origin = routeStart;
  const routeEndPoint = projectedCoordinate(routeEnd, origin, referenceLatitude);
  const geometryStartPoint = projectedCoordinate(geometryStart, origin, referenceLatitude);
  const geometryEndPoint = projectedCoordinate(geometryEnd, origin, referenceLatitude);
  const geometryDelta = {
    x: geometryEndPoint.x - geometryStartPoint.x,
    y: geometryEndPoint.y - geometryStartPoint.y,
  };
  const geometryLengthSquared = geometryDelta.x ** 2 + geometryDelta.y ** 2;
  if (geometryLengthSquared === 0) {
    return affectedRangesForPoint(routeStart, routeEnd, geometryStart, radiusMetres);
  }
  const projectionAt = (t) => ((routeEndPoint.x * t - geometryStartPoint.x) * geometryDelta.x
    + (routeEndPoint.y * t - geometryStartPoint.y) * geometryDelta.y) / geometryLengthSquared;
  const projectionStart = projectionAt(0);
  const projectionDelta = projectionAt(1) - projectionStart;
  const breakpoints = [0, 1];
  if (Math.abs(projectionDelta) > 1e-12) {
    for (const boundary of [0, 1]) {
      const routeT = (boundary - projectionStart) / projectionDelta;
      if (routeT > 0 && routeT < 1) breakpoints.push(routeT);
    }
  }
  breakpoints.sort((left, right) => left - right);
  const distanceSquaredAt = (t) => {
    const x = routeEndPoint.x * t;
    const y = routeEndPoint.y * t;
    const projection = Math.max(0, Math.min(1, projectionAt(t)));
    const nearestX = geometryStartPoint.x + projection * geometryDelta.x;
    const nearestY = geometryStartPoint.y + projection * geometryDelta.y;
    return (x - nearestX) ** 2 + (y - nearestY) ** 2;
  };
  return breakpoints.slice(0, -1).flatMap((from, index) => quadraticRanges(
    distanceSquaredAt, radiusMetres ** 2, from, breakpoints[index + 1],
  ));
}

function mergeAffectedRanges(ranges) {
  const sorted = ranges.filter(([from, to]) => Number.isFinite(from) && Number.isFinite(to) && to >= from)
    .sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  const merged = [];
  for (const range of sorted) {
    const previous = merged.at(-1);
    if (previous && range[0] <= previous[1] + 0.01) previous[1] = Math.max(previous[1], range[1]);
    else merged.push([...range]);
  }
  return merged;
}

function geometrySegments(geometry) {
  if (geometry.type === 'LineString') return [geometry.coordinates];
  if (geometry.type === 'Polygon') return geometry.coordinates;
  if (geometry.type === 'MultiPolygon') return geometry.coordinates.flat();
  return [];
}

function pointInsideGeometry(point, geometry) {
  const insidePolygon = (polygon) => pointInsideRing(point, polygon[0])
    && !polygon.slice(1).some((ring) => pointInsideRing(point, ring));
  if (geometry.type === 'Polygon') return insidePolygon(geometry.coordinates);
  if (geometry.type === 'MultiPolygon') return geometry.coordinates.some(insidePolygon);
  return false;
}

function routeCoordinateAt(start, end, t) {
  return {
    longitude: start[0] + (end[0] - start[0]) * t,
    latitude: start[1] + (end[1] - start[1]) * t,
  };
}

export function impactOfGeometryOnRoute(routePointsValue, geometryValue, affectedRadiusMetres, options = {}) {
  if (typeof affectedRadiusMetres !== 'number' || !Number.isFinite(affectedRadiusMetres)
    || affectedRadiusMetres <= 0 || affectedRadiusMetres > 100_000) {
    throw new RangeError('affectedRadiusMetres must be a finite positive number no greater than 100,000');
  }
  const route = normalizeRoute(routePointsValue);
  const geometry = normalizeGeoJsonGeometry(geometryValue);
  const budget = options.budget ?? createRouteGeometryBudget();
  if (!budget?.[ROUTE_BUDGET_MARKER]) throw new TypeError('options.budget must be a route geometry budget');
  const routeCoordinates = route.map((point) => [point.longitude, point.latitude]);
  const segmentLengths = route.slice(0, -1).map((point, index) => haversineDistanceMetres(point, route[index + 1]));
  const cumulative = [0];
  for (const length of segmentLengths) cumulative.push(cumulative.at(-1) + length);
  const lines = geometrySegments(geometry);
  const geometryCoordinatePairs = lines.reduce((sum, line) => sum + line.length, 0);
  let nearest = { distance: Number.POSITIVE_INFINITY, along: 0 };
  const affectedRanges = [];
  const nearestProbes = [];
  for (let routeIndex = 0; routeIndex < route.length - 1; routeIndex += 1) {
    const start = routeCoordinates[routeIndex];
    const end = routeCoordinates[routeIndex + 1];
    const length = segmentLengths[routeIndex];
    const probes = [];
    const ranges = [];
    if (geometry.type === 'Point') {
      consumeRouteGeometryWork(budget, 1);
      probes.push(closestPointToRouteSegment(start, end, geometry.coordinates));
      ranges.push(...affectedRangesForPoint(start, end, geometry.coordinates, affectedRadiusMetres));
    } else {
      for (const line of lines) {
        for (let geometryIndex = 0; geometryIndex < line.length - 1; geometryIndex += 1) {
          consumeRouteGeometryWork(budget, 1);
          probes.push(closestRouteToGeometrySegment(start, end, line[geometryIndex], line[geometryIndex + 1]));
          ranges.push(...affectedRangesForSegments(
            start, end, line[geometryIndex], line[geometryIndex + 1], affectedRadiusMetres,
          ));
        }
      }
    }

    for (const probe of probes) {
      const along = cumulative[routeIndex] + probe.routeT * length;
      nearestProbes.push({ distance: probe.distance, along });
      if (probe.distance < nearest.distance || probe.distance === nearest.distance && along < nearest.along) {
        nearest = { distance: probe.distance, along };
      }
    }

    if (geometry.type === 'Polygon' || geometry.type === 'MultiPolygon') {
      const breakpoints = [0, 1, ...probes.filter((probe) => probe.distance < 0.001).map((probe) => probe.routeT)]
        .sort((left, right) => left - right);
      for (let index = 0; index < breakpoints.length - 1; index += 1) {
        const from = breakpoints[index];
        const to = breakpoints[index + 1];
        const midpointT = (from + to) / 2;
        const midpoint = routeCoordinateAt(start, end, midpointT);
        consumeRouteGeometryWork(budget, geometryCoordinatePairs * 2);
        if (pointInsideGeometry(midpoint, geometry)) {
          ranges.push([from, to]);
          const along = cumulative[routeIndex] + midpointT * length;
          if (nearest.distance > 0 || nearest.distance === 0 && along < nearest.along) {
            nearest = { distance: 0, along };
          }
          nearestProbes.push({ distance: 0, along });
        }
      }
    }

    for (const [from, to] of ranges) {
      affectedRanges.push([cumulative[routeIndex] + from * length, cumulative[routeIndex] + to * length]);
    }
  }
  const mergedRanges = mergeAffectedRanges(affectedRanges);
  if (!mergedRanges.length || nearest.distance > affectedRadiusMetres) return null;
  const allSections = mergedRanges.map(([entry, exit]) => {
    const sectionProbes = nearestProbes.filter((probe) => probe.along >= entry - 0.01 && probe.along <= exit + 0.01)
      .sort((left, right) => left.distance - right.distance || left.along - right.along);
    const closest = sectionProbes[0]?.along ?? (entry + exit) / 2;
    return Object.freeze({
      entryAlongMetres: Math.round(entry),
      closestAlongMetres: Math.round(Math.max(entry, Math.min(exit, closest))),
      exitAlongMetres: Math.round(exit),
    });
  });
  const sections = allSections.slice(0, MAX_ROUTE_IMPACT_SECTIONS);
  const firstSection = sections[0];
  return Object.freeze({
    distanceToRouteMetres: Math.round(nearest.distance),
    entryAlongMetres: firstSection.entryAlongMetres,
    closestAlongMetres: firstSection.closestAlongMetres,
    exitAlongMetres: firstSection.exitAlongMetres,
    routeLengthMetres: Math.round(cumulative.at(-1)),
    sections: Object.freeze(sections),
    sectionsTruncated: allSections.length > sections.length,
  });
}
