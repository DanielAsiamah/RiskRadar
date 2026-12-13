import assert from 'node:assert/strict';
import test from 'node:test';

import { createLiveIncidentRouteHandler } from './routes.mjs';
import { createLiveSourceDefinitions } from './sources.mjs';

function createRequest({ method = 'GET', body = null, headers = {} } = {}) {
  const chunks = body === null ? [] : [Buffer.from(JSON.stringify(body))];
  return { method, headers, [Symbol.asyncIterator]: async function* () { yield* chunks; } };
}

function createResponse() {
  return {
    statusCode: 0, headers: {}, body: '',
    writeHead(statusCode, headers) { this.statusCode = statusCode; this.headers = headers; },
    end(body = '') { this.body = body; },
  };
}

const pointAnalysis = {
  postcode: 'BR1 5NN',
  postcodeData: { latitude: 51.4062, longitude: 0.0186 },
  crimeData: { crimeScore: 34, timingContext: { adjustedScore: 36, totalAdjustment: 2, factors: [{ id: 'night', label: 'Late-night pressure', points: 2 }] } },
};

test('one failed route baseline does not discard other samples and can recover on the next refresh', async () => {
  let fail = true;
  const routes = createLiveIncidentRouteHandler(dependencies({ analyzeRoutePoint: async ({ latitude }) => {
    if (fail && latitude === 51.51) throw Object.assign(new Error('private provider failure'), { statusCode: 504 });
    return pointAnalysis;
  } }));
  const body = { routeSamples: [
    { id: '0', latitude: 51.5, longitude: -0.1 }, { id: '8', latitude: 51.51, longitude: -0.1 },
  ] };
  const response = createResponse();
  await routes.handle(createRequest({ method: 'POST', body }), response, new URL('http://localhost/api/live-risk'));
  assert.equal(response.statusCode, 200, response.body);
  const partial = JSON.parse(response.body);
  assert.equal(partial.live.samples[0].liveScore, 36);
  assert.equal(partial.live.samples[1].dataAvailable, false);
  assert.equal(partial.live.samples[1].liveScore, null);
  assert.equal(partial.live.samples[1].riskLevel, 'unknown');
  assert.equal(partial.live.exposureWeightedLiveScore, null);
  assert.equal(response.body.includes('private provider'), false);
  fail = false;
  const recovered = createResponse();
  await routes.handle(createRequest({ method: 'POST', body }), recovered, new URL('http://localhost/api/live-risk'));
  assert.equal(recovered.statusCode, 200);
  assert.equal(JSON.parse(recovered.body).live.samples[1].liveScore, 36);
});

test('all missing baselines remain unknown while independent incident evidence is retained', async () => {
  const deps = dependencies({ analyzeRoutePoint: async () => { throw new Error('baseline offline'); } });
  deps.store.listPublicIncidents = async () => [{
    id: 'flood-without-baseline', category: 'flood', severity: 4, confidence: 1,
    affectedRadiusMetres: 300, publicationState: 'published', verificationLevel: 'Official',
    status: 'active', lastObservedAt: '2026-08-27T18:00:00.000Z',
    geometry: { type: 'Point', coordinates: [-0.1, 51.5] }, centroid: { latitude: 51.5, longitude: -0.1 },
    title: 'Official flood warning', provider: 'environment-agency', rawPayload: { secret: true },
  }];
  const routes = createLiveIncidentRouteHandler(deps);
  const response = createResponse();
  await routes.handle(createRequest({ method: 'POST', body: { routeSamples: [
    { id: '0', latitude: 51.5, longitude: -0.1 },
  ] } }), response, new URL('http://localhost/api/live-risk'));
  assert.equal(response.statusCode, 200, response.body);
  const payload = JSON.parse(response.body);
  assert.equal(payload.live.samples[0].liveScore, null);
  assert.equal(payload.live.samples[0].contributors[0].scoreContribution, null);
  assert.deepEqual(payload.incidents.map((item) => item.id), ['flood-without-baseline']);
  assert.equal(response.body.includes('rawPayload'), false);
});

test('invalid or ambiguous risk requests are rejected before any analysis starts', async () => {
  let calls = 0;
  const analyze = async () => { calls += 1; return pointAnalysis; };
  const routes = createLiveIncidentRouteHandler(dependencies({ analyzePoint: analyze, analyzeLocation: analyze, analyzeRoutePoint: analyze }));
  for (const body of [
    { latitude: null, longitude: null }, { latitude: '', longitude: 0 }, { latitude: true, longitude: 0 },
    { postcode: 'BR1 5NN', latitude: 51.5, longitude: -0.1 },
    { routeSamples: [{ id: 'a', latitude: 51.5, longitude: -0.1 }, { id: 'b', latitude: 999, longitude: 0 }] },
    { routeSamples: [{ id: 'same', latitude: 51.5, longitude: -0.1 }, { id: 'same', latitude: 51.6, longitude: -0.1 }] },
    { routeSamples: [{ id: 'a', latitude: 51.5, longitude: -0.1 }], routePoints: [{ latitude: 51.5, longitude: -0.1 }] },
    { routeSamples: [{ id: 'a', latitude: 51.5, longitude: -0.1 }], routePoints: Array.from({ length: 5001 }, () => ({ latitude: 51.5, longitude: -0.1 })) },
  ]) {
    const response = createResponse();
    await routes.handle(createRequest({ method: 'POST', body }), response, new URL('http://localhost/api/live-risk'));
    assert.equal(response.statusCode, 400, JSON.stringify(body));
    assert.equal(JSON.parse(response.body).code, 'LIVE_REQUEST_INVALID');
  }
  assert.equal(calls, 0);
});

test('oversized live-risk request bodies are rejected before analysis', async () => {
  let calls = 0;
  const analyze = async () => { calls += 1; return pointAnalysis; };
  const routes = createLiveIncidentRouteHandler(dependencies({ analyzeRoutePoint: analyze }));
  const response = createResponse();
  await routes.handle(createRequest({ method: 'POST', body: {
    routeSamples: [{ id: 'a', latitude: 51.5, longitude: -0.1 }], padding: 'x'.repeat(500_001),
  } }), response, new URL('http://localhost/api/live-risk'));
  assert.equal(response.statusCode, 400);
  assert.equal(JSON.parse(response.body).code, 'LIVE_REQUEST_INVALID');
  assert.equal(calls, 0);
});

test('upstream failures use retryable server responses without leaking raw provider errors', async () => {
  for (const statusCode of [502, 504]) {
    const routes = createLiveIncidentRouteHandler(dependencies({ analyzePoint: async () => {
      throw Object.assign(new Error('private upstream URL and credential'), { statusCode });
    } }));
    const response = createResponse();
    await routes.handle(createRequest({ method: 'POST', body: { latitude: 51.5, longitude: -0.1 } }), response, new URL('http://localhost/api/live-risk'));
    assert.equal(response.statusCode, statusCode);
    assert.equal(JSON.parse(response.body).code, 'LIVE_RISK_UNAVAILABLE');
    assert.equal(response.body.includes('credential'), false);
  }
});

test('malformed per-point analysis is isolated just like a failed lookup', async () => {
  for (const crimeData of [
    { crimeScore: 101 }, { crimeScore: 20, timingContext: { adjustedScore: -1 } },
    { crimeScore: 20, timingContext: { factors: 'invalid upstream shape' } },
  ]) {
    const routes = createLiveIncidentRouteHandler(dependencies({ analyzeRoutePoint: async ({ latitude }) => (
      latitude === 51.5 ? { crimeData } : pointAnalysis
    ) }));
    const response = createResponse();
    await routes.handle(createRequest({ method: 'POST', body: { routeSamples: [
      { id: '0', latitude: 51.5, longitude: -0.1 }, { id: '1', latitude: 51.6, longitude: -0.1 },
    ] } }), response, new URL('http://localhost/api/live-risk'));
    assert.equal(response.statusCode, 200, response.body);
    const payload = JSON.parse(response.body);
    assert.equal(payload.live.samples[0].liveScore, null);
    assert.equal(payload.live.samples[1].liveScore, 36);
  }
});

test('an incident-store outage is not disguised as a successful empty incident layer', async () => {
  const deps = dependencies();
  deps.store.listPublicIncidents = async () => { throw new Error('private store failure'); };
  const routes = createLiveIncidentRouteHandler(deps);
  const response = createResponse();
  await routes.handle(createRequest({ method: 'POST', body: { routeSamples: [
    { id: '0', latitude: 51.5, longitude: -0.1 },
  ] } }), response, new URL('http://localhost/api/live-risk'));
  assert.equal(response.statusCode, 502);
  assert.equal(JSON.parse(response.body).code, 'LIVE_RISK_UNAVAILABLE');
  assert.equal(response.body.includes('private'), false);
});

test('route refresh discloses stale and disconnected sources without changing the historical score', async () => {
  const deps = dependencies({ sourceDefinitions: createLiveSourceDefinitions() });
  deps.store.listSourceStates = async () => [{
    sourceId: 'environment-agency-floods-england', state: 'healthy',
    lastSuccessAt: '2026-08-27T17:00:00.000Z',
  }];
  const routes = createLiveIncidentRouteHandler(deps);
  const response = createResponse();
  await routes.handle(createRequest({ method: 'POST', body: { routeSamples: [
    { id: '0', latitude: 51.5, longitude: -0.1 },
  ] } }), response, new URL('http://localhost/api/live-risk'));
  const payload = JSON.parse(response.body);
  assert.equal(response.statusCode, 200);
  assert.equal(payload.liveData?.status, 'unavailable');
  assert.equal(payload.liveData.sources[0].state, 'stale');
  assert.equal(payload.liveData.sources[1].state, 'not-configured');
  assert.equal(payload.live.samples[0].liveScore, 36);
});

test('public source status ages out and a source-state read failure is disclosed', async () => {
  const deps = dependencies({ sourceDefinitions: createLiveSourceDefinitions() });
  deps.store.listSourceStates = async () => [{
    sourceId: 'environment-agency-floods-england', state: 'healthy', lastSuccessAt: '2026-08-27T16:00:00Z',
  }];
  const routes = createLiveIncidentRouteHandler(deps);
  for (const path of ['/api/live-source-status', '/api/live-incidents?lat=51.5&lng=-0.1']) {
    const response = createResponse();
    await routes.handle(createRequest(), response, new URL(`http://localhost${path}`));
    const payload = JSON.parse(response.body);
    assert.equal(payload.sources[0].state, 'stale');
    assert.equal(payload.network.status, 'limited');
    assert.equal(payload.liveData.status, 'unavailable');
  }
  deps.store.listSourceStates = async () => { throw new Error('database offline'); };
  const response = createResponse();
  await routes.handle(createRequest({ method: 'POST', body: { latitude: 51.5, longitude: -0.1 } }), response, new URL('http://localhost/api/live-risk'));
  const payload = JSON.parse(response.body);
  assert.equal(response.statusCode, 200);
  assert.equal(payload.liveData.status, 'unavailable');
  assert.equal(payload.liveData.sources[0].state, 'failed');
  assert.equal(payload.live.liveScore, 36);
});

test('route refresh uses its lightweight analysis dependency instead of a full area report', async () => {
  const calls = [];
  const routes = createLiveIncidentRouteHandler(dependencies({
    analyzePoint: async () => { throw new Error('Full report must not run for a route'); },
    analyzeRoutePoint: async (point) => { calls.push(point); return pointAnalysis; },
  }));
  const response = createResponse();
  await routes.handle(createRequest({ method: 'POST', body: { routeSamples: [
    { id: '0', latitude: 51.5, longitude: -0.1 },
  ] } }), response, new URL('http://localhost/api/live-risk'));
  assert.equal(response.statusCode, 200);
  assert.deepEqual(calls, [{ latitude: 51.5, longitude: -0.1 }]);
  assert.equal(JSON.parse(response.body).live.samples[0].liveScore, 36);
});

test('route refresh queries every sample and deduplicates overlapping incident results', async () => {
  const queried = [];
  const deps = dependencies();
  const incident = {
    id: 'destination-flood', category: 'flood', severity: 5, confidence: 1,
    affectedRadiusMetres: 500, publicationState: 'published', verificationLevel: 'Official',
    status: 'active', lastObservedAt: '2026-08-27T18:00:00.000Z',
    geometry: { type: 'Point', coordinates: [-1, 53] },
    centroid: { latitude: 53, longitude: -1 }, title: 'Flooding at destination',
    summary: 'Official flood warning affects the destination.', provider: 'environment-agency',
    locationLabel: 'Destination road', locationPrecision: 'road-segment',
    sourceUrl: 'https://environment.data.gov.uk/flood-monitoring/id/floods/example',
    rawPayload: { mustNotLeak: true }, evidence: [{ private: true }],
  };
  const outsideImpactArea = {
    ...incident,
    id: 'nearby-but-not-contributing',
    title: 'Distant flood warning',
    geometry: { type: 'Point', coordinates: [-1, 53.1] },
    centroid: { latitude: 53.1, longitude: -1 },
  };
  deps.store.listPublicIncidents = async ({ point }) => {
    queried.push(point.latitude);
    return point.latitude === 53 ? [incident, incident, outsideImpactArea] : [];
  };
  const routes = createLiveIncidentRouteHandler(deps);
  const response = createResponse();
  await routes.handle(createRequest({ method: 'POST', body: { routeSamples: [
    { id: 'start', latitude: 51, longitude: -1 },
    { id: 'end', latitude: 53, longitude: -1 },
  ] } }), response, new URL('http://localhost/api/live-risk'));
  assert.equal(response.statusCode, 200);
  assert.deepEqual(queried, [51, 53]);
  const payload = JSON.parse(response.body);
  assert.ok(payload.live.samples[1].liveScore > 36);
  assert.equal(payload.live.samples[1].contributors.length, 1);
  assert.deepEqual(payload.incidents.map((item) => item.id), ['destination-flood']);
  assert.equal(payload.incidents[0].title, 'Flooding at destination');
  assert.equal('rawPayload' in payload.incidents[0], false);
  assert.equal('evidence' in payload.incidents[0], false);
});

test('full route geometry returns a between-sample incident without changing sample scores', async () => {
  const deps = dependencies();
  const corridorIncident = {
    id: 'between-samples', fingerprint: 'flood|between', category: 'flood', subcategory: 'flood-warning',
    severity: 4, confidence: 1, affectedRadiusMetres: 100, publicationState: 'published',
    verificationLevel: 'Official', status: 'active', currentVersion: 3,
    firstObservedAt: '2026-08-27T17:00:00.000Z', lastObservedAt: '2026-08-27T18:00:00.000Z',
    expiresAt: '2026-08-27T20:00:00.000Z', sourceUpdatedAt: '2026-08-27T18:00:00.000Z',
    geometry: { type: 'Point', coordinates: [-0.11, 51.5] }, centroid: { latitude: 51.5, longitude: -0.11 },
    title: 'Flooding between samples', summary: 'Official flood warning affects the route.',
    provider: 'environment-agency', locationLabel: 'Midway Road', locationPrecision: 'road-segment',
    sourceUrl: 'https://environment.data.gov.uk/flood-monitoring/id/floods/midway',
    riskConstraints: { maxScoreDelta: null, canTriggerMajorAlert: true, canTriggerRouteAvoidance: true },
    rawPayload: { secret: true }, evidence: [{ private: true }],
  };
  deps.store.listPublicRouteIncidents = async () => ({ truncated: false, incidents: [{
    ...corridorIncident,
    routeImpact: { distanceToRouteMetres: 0, entryAlongMetres: 590, closestAlongMetres: 690,
      exitAlongMetres: 790, routeLengthMetres: 1384, sections: [{
        entryAlongMetres: 590, closestAlongMetres: 690, exitAlongMetres: 790,
      }], sectionsTruncated: false },
  }] });
  const routes = createLiveIncidentRouteHandler(deps);
  const response = createResponse();
  await routes.handle(createRequest({ method: 'POST', body: {
    routeSamples: [
      { id: 'start', latitude: 51.5, longitude: -0.12 }, { id: 'end', latitude: 51.5, longitude: -0.10 },
    ],
    routePoints: [
      { latitude: 51.5, longitude: -0.12 }, { latitude: 51.5, longitude: -0.10 },
    ],
  } }), response, new URL('http://localhost/api/live-risk'));
  assert.equal(response.statusCode, 200, response.body);
  const payload = JSON.parse(response.body);
  assert.equal(payload.coverage.mode, 'full-route');
  assert.equal(payload.coverage.truncated, false);
  assert.deepEqual(payload.incidents.map((item) => item.id), ['between-samples']);
  assert.equal(payload.live.samples[0].liveScore, 36);
  assert.equal(payload.live.samples[1].liveScore, 36);
  assert.deepEqual(payload.live.samples.flatMap((sample) => sample.contributors), []);
  assert.deepEqual(payload.incidentImpacts, [{
    incidentId: 'between-samples', distanceToRouteMetres: 0, entryAlongMetres: 590,
    closestAlongMetres: 690, exitAlongMetres: 790, routeLengthMetres: 1384,
    sections: [{ entryAlongMetres: 590, closestAlongMetres: 690, exitAlongMetres: 790 }],
    sectionsTruncated: false,
    incidentAlert: {
      incidentId: 'between-samples', version: 3, provider: 'environment-agency',
      title: 'Flooding between samples', locationLabel: 'Midway Road', severity: 4,
      verificationLabel: 'Official', observedAt: '2026-08-27T18:00:00.000Z',
      expiresAt: '2026-08-27T20:00:00.000Z',
      sourceUrl: 'https://environment.data.gov.uk/flood-monitoring/id/floods/midway',
    },
  }]);
  assert.equal(response.body.includes('rawPayload'), false);
  assert.equal(response.body.includes('private'), false);
});

test('accepts five thousand route points without increasing historical analysis calls', async () => {
  let analyzed = 0;
  let receivedPoints = 0;
  const deps = dependencies({ analyzeRoutePoint: async () => { analyzed += 1; return pointAnalysis; } });
  deps.store.listPublicRouteIncidents = async ({ routePoints }) => {
    receivedPoints = routePoints.length;
    return { incidents: [], truncated: true };
  };
  const routes = createLiveIncidentRouteHandler(deps);
  const response = createResponse();
  await routes.handle(createRequest({ method: 'POST', body: {
    routeSamples: [
      { id: 'start', latitude: 51.5, longitude: -0.12 }, { id: 'end', latitude: 51.5, longitude: -0.10 },
    ],
    routePoints: Array.from({ length: 5000 }, (_, index) => ({
      latitude: 51.5, longitude: -0.12 + index / 1_000_000,
    })),
  } }), response, new URL('http://localhost/api/live-risk'));
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(receivedPoints, 5000);
  assert.equal(analyzed, 2);
  assert.equal(JSON.parse(response.body).coverage.truncated, true);
});

function dependencies(overrides = {}) {
  return {
    store: {
      describeDurability: () => ({ driver: 'memory', durability: 'ephemeral', persistent: false, disclosure: 'Cleared on restart.' }),
      listSourceStates: async () => [{ sourceId: 'environment-agency-floods-england', state: 'healthy' }],
      listPublicIncidents: async () => [], getIncident: async () => null,
      listPublicRouteIncidents: async () => ({ incidents: [], truncated: false }),
      listPublicVersions: async () => [], listPublicEvidence: async () => [],
    },
    ingestionService: { run: async () => ({ status: 'success', sourceId: 'environment-agency-floods-england' }) },
    sourceDefinitions: [{ id: 'environment-agency-floods-england', coverage: { countries: ['England'] } }],
    analyzeLocation: async () => pointAnalysis,
    analyzePoint: async () => pointAnalysis,
    ingestionSecret: 'test-secret-with-at-least-thirty-two-characters',
    now: () => new Date('2026-08-27T18:00:00.000Z'),
    ...overrides,
  };
}

test('nearby list returns bounded public network metadata', async () => {
  const routes = createLiveIncidentRouteHandler(dependencies());
  const response = createResponse();
  const handled = await routes.handle(createRequest(), response, new URL('http://localhost/api/live-incidents?lat=51.4062&lng=0.0186'));
  const payload = JSON.parse(response.body);
  assert.equal(handled, true);
  assert.equal(response.statusCode, 200);
  assert.equal(payload.query.radiusKm, 10);
  assert.equal(payload.query.limit, 50);
  assert.equal(payload.network.durability, 'ephemeral');
  assert.match(payload.disclaimer, /not an emergency service/);
});

test('live risk derives baseline and context from server analysis rather than client scores', async () => {
  const routes = createLiveIncidentRouteHandler(dependencies());
  const response = createResponse();
  await routes.handle(createRequest({ method: 'POST', body: { postcode: 'BR1 5NN', baselineScore: 100 } }), response, new URL('http://localhost/api/live-risk'));
  const payload = JSON.parse(response.body);
  assert.equal(response.statusCode, 200);
  assert.equal(payload.historical.baselineScore, 34);
  assert.equal(payload.context.contextScore, 36);
  assert.equal(payload.live.liveScore, 36);
});

test('invalid query and ingestion authentication receive stable errors', async () => {
  const routes = createLiveIncidentRouteHandler(dependencies());
  const invalid = createResponse();
  await routes.handle(createRequest(), invalid, new URL('http://localhost/api/live-incidents?lat=nope&lng=0'));
  assert.deepEqual(JSON.parse(invalid.body), { error: 'Latitude, longitude, radiusKm, and limit must be within the documented live-query bounds.', code: 'LIVE_QUERY_INVALID' });

  const unauthorised = createResponse();
  await routes.handle(createRequest({ method: 'POST', body: { sourceId: 'environment-agency-floods-england' } }), unauthorised, new URL('http://localhost/api/internal/live-ingestion/run'));
  assert.equal(unauthorised.statusCode, 401);
  assert.equal(JSON.parse(unauthorised.body).code, 'LIVE_INGESTION_UNAUTHORISED');
});

test('correct ingestion secret starts the named source once and unrelated paths are ignored', async () => {
  let requestedBy = null;
  const routes = createLiveIncidentRouteHandler(dependencies({ ingestionService: { run: async (input) => { requestedBy = input.requestedBy; return { status: 'success' }; } } }));
  const response = createResponse();
  await routes.handle(createRequest({ method: 'POST', headers: { 'x-live-ingestion-secret': 'test-secret-with-at-least-thirty-two-characters' }, body: { sourceId: 'environment-agency-floods-england' } }), response, new URL('http://localhost/api/internal/live-ingestion/run'));
  assert.equal(response.statusCode, 202);
  assert.equal(requestedBy, 'operator-api');
  assert.equal(await routes.handle(createRequest(), createResponse(), new URL('http://localhost/not-live')), false);
});
