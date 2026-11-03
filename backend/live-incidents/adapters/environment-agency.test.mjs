import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { createEnvironmentAgencyAdapter } from './environment-agency.mjs';
import { createLiveIncidentIngestionService } from '../ingestion-service.mjs';
import { createMemoryLiveIncidentStore } from '../memory-store.mjs';
import { LIVE_SOURCE_DEFINITIONS, createInitialSourceStates } from '../sources.mjs';

const fixture = async (name) => JSON.parse(await readFile(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
const now = () => new Date('2026-08-27T18:00:00.000Z');

function responseFor(payload, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json', 'last-modified': 'Thu, 27 Aug 2026 17:45:00 GMT', ...headers },
  });
}

test('source catalogue declares only the Environment Agency as a configured free live feed', () => {
  const environmentAgency = LIVE_SOURCE_DEFINITIONS.find((source) => source.id === 'environment-agency-floods-england');
  assert.equal(environmentAgency.defaultState, 'enabled');
  assert.equal(environmentAgency.pollIntervalMs, 15 * 60 * 1000);
  assert.deepEqual(environmentAgency.coverage.countries, ['England']);
  assert.equal(LIVE_SOURCE_DEFINITIONS.find((source) => source.id === 'tfl-disruptions-london').defaultState, 'not-configured');
  assert.equal(LIVE_SOURCE_DEFINITIONS.find((source) => source.id === 'national-highways-england').defaultState, 'disabled');
  const states = createInitialSourceStates({}, now);
  assert.match(states.find((state) => state.sourceId === 'flood-wales').disclosure, /not yet connected/);
});

test('normalises one official England flood alert with its area polygon', async () => {
  const floods = await fixture('environment-agency-floods.json');
  const area = await fixture('environment-agency-area.json');
  const polygon = await fixture('environment-agency-polygon.json');
  const responses = new Map([
    ['/flood-monitoring/id/floods', floods],
    ['/flood-monitoring/id/floodAreas/034WAF428', area],
    ['/flood-monitoring/id/floodAreas/034WAF428/polygon', polygon],
  ]);
  const adapter = createEnvironmentAgencyAdapter({
    fetchImpl: async (input) => responseFor(responses.get(new URL(input).pathname)),
    now,
    sleep: async () => {},
    random: () => 0,
  });
  const result = await adapter.fetchChanges({ cursor: null, runId: 'run-ea-001' });
  assert.equal(result.status, 'success');
  assert.equal(result.records.length, 1);
  const record = result.records[0];
  assert.equal(record.incidentDraft.category, 'flood');
  assert.equal(record.incidentDraft.severity, 2);
  assert.equal(record.incidentDraft.locationPrecision, 'exact-area');
  assert.equal(record.incidentDraft.geometry.type, 'Polygon');
  assert.equal(record.observationInput.sourceUrl.startsWith('https://'), true);
  assert.equal(record.observationInput.sourcePublishedAt, '2026-08-27T16:09:22.000Z');
  assert.equal(record.observationInput.rawPayload.warning.floodAreaID, '034WAF428');
});

test('preserves an official flood area supplied as a GeoJSON MultiPolygon', async () => {
  const floods = await fixture('environment-agency-floods.json');
  const area = await fixture('environment-agency-area.json');
  const polygon = await fixture('environment-agency-polygon.json');
  const multipolygon = {
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'MultiPolygon',
        coordinates: [polygon.features[0].geometry.coordinates],
      },
    }],
  };
  const responses = new Map([
    ['/flood-monitoring/id/floods', floods],
    ['/flood-monitoring/id/floodAreas/034WAF428', area],
    ['/flood-monitoring/id/floodAreas/034WAF428/polygon', multipolygon],
  ]);
  const adapter = createEnvironmentAgencyAdapter({
    fetchImpl: async (input) => responseFor(responses.get(new URL(input).pathname)),
    now,
    sleep: async () => {},
    random: () => 0,
  });

  const result = await adapter.fetchChanges({ cursor: null, runId: 'run-ea-multipolygon' });
  assert.equal(result.records[0].incidentDraft.geometry.type, 'MultiPolygon');
  assert.equal(result.records[0].incidentDraft.geometry.coordinates.length, 1);
  assert.deepEqual(result.records[0].incidentDraft.geometry.coordinates[0][0][0], [-1.22, 52.78]);
});

test('fetches a full snapshot when a restored cursor has no matching cached body', async () => {
  let request;
  const adapter = createEnvironmentAgencyAdapter({
    fetchImpl: async (input, init) => {
      request = { input, init };
      return responseFor({ items: [] }, { etag: '"latest"' });
    },
    now,
  });
  const result = await adapter.fetchChanges({
    cursor: { etag: '"old"', lastModified: 'Thu, 27 Aug 2026 17:00:00 GMT' },
    runId: 'run-ea-304',
  });
  assert.equal(request.init.headers['if-none-match'], undefined);
  assert.equal(request.init.headers['if-modified-since'], undefined);
  assert.equal(result.status, 'success');
  assert.equal(result.fullSnapshot, true);
  assert.deepEqual(result.records, []);
});

test('a matching 304 reconfirms cached warnings without another version or absence reconciliation', async () => {
  const floods = await fixture('environment-agency-floods.json');
  const area = await fixture('environment-agency-area.json');
  const polygon = await fixture('environment-agency-polygon.json');
  let time = '2026-08-27T18:00:00.000Z';
  const clock = () => new Date(time);
  let listRequests = 0;
  const adapter = createEnvironmentAgencyAdapter({ now: clock,
    fetchImpl: async (input, init) => {
      const path = new URL(input).pathname;
      if (path === '/flood-monitoring/id/floods') {
        listRequests += 1;
        if (listRequests === 1) return responseFor(floods, { etag: '"snapshot-one"' });
        assert.equal(init.headers['if-none-match'], '"snapshot-one"');
        return new Response(null, { status: 304 });
      }
      if (path.endsWith('/polygon')) return responseFor(polygon);
      return responseFor(area);
    },
  });
  const store = createMemoryLiveIncidentStore({ sourceDefinitions: LIVE_SOURCE_DEFINITIONS, now: clock });
  const service = createLiveIncidentIngestionService({ store, adapters: [adapter], now: clock });
  await service.run({ sourceId: adapter.id });
  const [initial] = await store.listMatchCandidates();
  time = '2026-08-27T18:30:00.000Z';
  const checked = await service.run({ sourceId: adapter.id, force: true });
  assert.equal(checked.status, 'not-modified');
  assert.equal(checked.counts.resolved, 0);
  const current = await store.getIncident(initial.id);
  assert.equal(current.lastObservedAt, '2026-08-27T18:30:00.000Z');
  assert.equal(current.expiresAt, '2026-08-27T19:15:00.000Z');
  assert.equal((await store.listOutboxEvents()).length, 1);
  assert.equal((await store.listPublicIncidents({ point: current.centroid, radiusKm: 1, limit: 10,
    calculatedAt: '2026-08-27T18:50:00.000Z' })).length, 1);
  assert.equal((await store.getSourceCursor(adapter.id)).etag, '"snapshot-one"');
});

test('an unexpected 304 without a validated snapshot cannot claim successful confirmation', async () => {
  const adapter = createEnvironmentAgencyAdapter({ now,
    fetchImpl: async () => new Response(null, { status: 304 }),
  });
  await assert.rejects(adapter.fetchChanges({ runId: 'empty-304' }), /snapshot/i);
});

test('maps severity 1 to 5, severity 2 to 4, and severity 4 to resolving', async () => {
  const floods = await fixture('environment-agency-floods.json');
  const area = await fixture('environment-agency-area.json');
  const polygon = await fixture('environment-agency-polygon.json');
  const adapter = createEnvironmentAgencyAdapter({
    fetchImpl: async (input) => {
      const pathname = new URL(input).pathname;
      if (pathname === '/flood-monitoring/id/floods') return responseFor({ items: [
        { ...floods.items[0], floodAreaID: 'one', severityLevel: 1, floodArea: { ...floods.items[0].floodArea, '@id': 'https://environment.data.gov.uk/flood-monitoring/id/floodAreas/one', polygon: 'https://environment.data.gov.uk/flood-monitoring/id/floodAreas/one/polygon' } },
        { ...floods.items[0], floodAreaID: 'two', severityLevel: 2, floodArea: { ...floods.items[0].floodArea, '@id': 'https://environment.data.gov.uk/flood-monitoring/id/floodAreas/two', polygon: 'https://environment.data.gov.uk/flood-monitoring/id/floodAreas/two/polygon' } },
        { ...floods.items[0], floodAreaID: 'four', severityLevel: 4, floodArea: { ...floods.items[0].floodArea, '@id': 'https://environment.data.gov.uk/flood-monitoring/id/floodAreas/four', polygon: 'https://environment.data.gov.uk/flood-monitoring/id/floodAreas/four/polygon' } },
      ] });
      if (pathname.endsWith('/polygon')) return responseFor(polygon);
      return responseFor({ items: { ...area.items, polygon: `https://environment.data.gov.uk${pathname}/polygon` } });
    },
    now,
    sleep: async () => {},
    random: () => 0,
  });
  const result = await adapter.fetchChanges({ cursor: null, runId: 'run-ea-levels' });
  assert.deepEqual(result.records.map((record) => [record.incidentDraft.severity, record.incidentDraft.status]), [[5, 'active'], [4, 'active'], [1, 'resolving']]);
});

test('keeps usable official alerts when one area lookup fails', async () => {
  const floods = await fixture('environment-agency-floods.json');
  const area = await fixture('environment-agency-area.json');
  const polygon = await fixture('environment-agency-polygon.json');
  const warnings = [
    { ...floods.items[0], floodAreaID: 'broken', floodArea: { '@id': 'https://environment.data.gov.uk/flood-monitoring/id/floodAreas/broken' } },
    { ...floods.items[0], floodAreaID: 'working', floodArea: { '@id': 'https://environment.data.gov.uk/flood-monitoring/id/floodAreas/working' } },
  ];
  const adapter = createEnvironmentAgencyAdapter({
    fetchImpl: async (input) => {
      const pathname = new URL(input).pathname;
      if (pathname === '/flood-monitoring/id/floods') return responseFor({ items: warnings });
      if (pathname === '/flood-monitoring/id/floodAreas/broken') return new Response('upstream error', { status: 503 });
      if (pathname === '/flood-monitoring/id/floodAreas/working') return responseFor({ items: { ...area.items, polygon: 'https://environment.data.gov.uk/flood-monitoring/id/floodAreas/working/polygon' } });
      if (pathname === '/flood-monitoring/id/floodAreas/working/polygon') return responseFor(polygon);
      throw new Error(`Unexpected URL ${pathname}`);
    },
    now,
    sleep: async () => {},
    random: () => 0,
  });

  const result = await adapter.fetchChanges({ cursor: null, runId: 'run-ea-partial' });
  assert.equal(result.fullSnapshot, false, 'A failed area lookup must not resolve its existing warning as absent');
  assert.equal(result.status, 'success');
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].incidentDraft.externalId, 'working');
  assert.deepEqual(result.counts, { fetched: 2, accepted: 1, rejected: 1 });
});
