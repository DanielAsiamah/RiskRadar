import assert from 'node:assert/strict';
import test from 'node:test';
import * as routeAnalysis from './route-analysis.mjs';
import { haversineDistanceMetres } from './live-incidents/deduplication.mjs';
const { createRoutePointAnalyzer, requireRouteCrimeRecords } = routeAnalysis;

test('a stalled baseline lookup has a bounded deadline and can recover on the next check', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let stalled = true;
  const analyze = createRoutePointAnalyzer({
    loadCrimeData: async () => stalled ? new Promise(() => {}) : { crimeScore: 32 },
  });
  let failure;
  void analyze({ latitude: 51.5, longitude: -0.1 }).catch((error) => { failure = error; });
  t.mock.timers.tick(10_000);
  await new Promise(setImmediate);
  assert.match(failure?.message ?? '', /timed out/i);
  stalled = false;
  assert.equal((await analyze({ latitude: 51.5, longitude: -0.1 })).crimeData.crimeScore, 32);
});

test('route analysis retains the baseline and time context from a single crime lookup', async () => {
  const calls = [];
  const crimeData = { crimeScore: 34, timingContext: { adjustedScore: 36 }, contextLabel: 'On or near High Street' };
  const analyze = createRoutePointAnalyzer({ loadCrimeData: async (...args) => { calls.push(args); return crimeData; } });
  const result = await analyze({ latitude: 51.5, longitude: -0.1 });
  assert.deepEqual(calls, [[51.5, -0.1]]);
  assert.deepEqual(result, { crimeData });
});

test('route analysis propagates failed lookups and rejects missing baseline scores', async () => {
  const unavailable = createRoutePointAnalyzer({ loadCrimeData: async () => { throw new Error('Crime feed unavailable'); } });
  await assert.rejects(unavailable({ latitude: 51.5, longitude: -0.1 }), /Crime feed unavailable/);
  for (const crimeScore of [null, undefined, '', NaN, -1, 101]) {
    const analyze = createRoutePointAnalyzer({ loadCrimeData: async () => ({ crimeScore }) });
    await assert.rejects(analyze({ latitude: 51.5, longitude: -0.1 }), /valid baseline/i);
  }
});

test('a malformed police payload cannot become an empty low-risk dataset', () => {
  assert.deepEqual(requireRouteCrimeRecords([]), []);
  const crime = { category: 'robbery', month: '2026-05', location: { latitude: '51.5', longitude: '-0.1' } };
  assert.deepEqual(requireRouteCrimeRecords([crime]), [crime]);
  for (const payload of [null, {}, { error: 'busy' }, [null], [{}], [{ ...crime, location: null }],
    ...['', ' ', false].map((latitude) => [{ ...crime, location: { ...crime.location, latitude } }]),
  ]) {
    assert.throws(() => requireRouteCrimeRecords(payload), /unavailable or malformed/i);
  }
});

const crimeAt = (id, latitude, longitude = -0.1) => ({ id, category: 'robbery', month: '2026-09',
  location: { latitude: String(latitude), longitude: String(longitude) } });
const anchor = { latitude: 51.5, longitude: -0.1 };
const nearby = { latitude: 51.5058, longitude: -0.1 };
const within = (records, point, radius) => records.filter((crime) => haversineDistanceMetres(point,
  { latitude: Number(crime.location.latitude), longitude: Number(crime.location.longitude) }) <= radius);

test('overlapping route lookups share one in-flight dataset without moving either scoring centre', async () => {
  assert.equal(typeof routeAnalysis.createRouteCrimeLoader, 'function');
  const records = [crimeAt(1, 51.5), crimeAt(2, 51.5135), crimeAt(3, 51.493), crimeAt(4, 51.5058)];
  let calls = 0;
  let finish;
  const load = routeAnalysis.createRouteCrimeLoader({ loadRecords: async () => {
    calls += 1;
    return new Promise((resolve) => { finish = resolve; });
  } });
  const first = load(anchor.latitude, anchor.longitude);
  const second = load(nearby.latitude, nearby.longitude);
  await new Promise(setImmediate);
  assert.equal(calls, 1);
  finish(records);
  const [firstRecords, secondRecords] = await Promise.all([first, second]);
  for (const [point, result] of [[anchor, firstRecords], [nearby, secondRecords]]) {
    for (const radius of [400, 900]) assert.deepEqual(within(result, point, radius), within(records, point, radius));
  }
  assert.notDeepEqual(within(firstRecords, anchor, 400), within(secondRecords, nearby, 400));
});

test('a point outside full context coverage gets its own dataset rather than an undercount', async () => {
  const calls = [];
  const load = routeAnalysis.createRouteCrimeLoader({ loadRecords: async (latitude, longitude) => {
    calls.push([latitude, longitude]);
    return [crimeAt(calls.length, latitude, longitude)];
  } });
  await load(anchor.latitude, anchor.longitude);
  const outside = await load(51.507, -0.1);
  assert.equal(calls.length, 2);
  assert.equal(outside[0].id, 2);
  const cached = await load(51.5071, -0.1);
  assert.equal(cached[0].id, 2);
  assert.equal(calls.length, 2);
});

test('failed or malformed shared loads are removed so a later refresh can recover', async () => {
  for (const failure of [new Error('Police API busy'), { error: 'invalid data' }]) {
    let calls = 0;
    const load = routeAnalysis.createRouteCrimeLoader({ loadRecords: async () => {
      calls += 1;
      if (calls === 1) {
        if (failure instanceof Error) throw failure;
        return failure;
      }
      return [crimeAt(1, 51.5)];
    } });
    const results = await Promise.allSettled([load(51.5, -0.1), load(51.501, -0.1)]);
    assert.ok(results.every((result) => result.status === 'rejected'));
    assert.equal(calls, 1);
    assert.equal((await load(51.5, -0.1))[0].id, 1);
    assert.equal(calls, 2);
  }
});

test('shared records expire and completed entries are bounded', async () => {
  let now = 0;
  let calls = 0;
  const load = routeAnalysis.createRouteCrimeLoader({ now: () => now, ttlMs: 1000, maxEntries: 1,
    loadRecords: async (latitude, longitude) => { calls += 1; return [crimeAt(calls, latitude, longitude)]; } });
  await load(51.5, -0.1);
  now = 999;
  await load(51.501, -0.1);
  assert.equal(calls, 1);
  now = 1000;
  assert.equal((await load(51.5, -0.1))[0].id, 2);
  await load(52, -1);
  assert.equal((await load(51.5, -0.1))[0].id, 4);
});

test('pending shared lookups are bounded without evicting an active request', async () => {
  let finish;
  let calls = 0;
  const load = routeAnalysis.createRouteCrimeLoader({ maxEntries: 1, loadRecords: async () => {
    calls += 1; return new Promise((resolve) => { finish = resolve; });
  } });
  const first = load(51.5, -0.1);
  const shared = load(51.501, -0.1);
  await assert.rejects(load(52, -1), { statusCode: 503 });
  assert.equal(calls, 1);
  finish([]);
  assert.deepEqual(await first, []);
  assert.deepEqual(await shared, []);
});

test('invalid route coordinates never enter the shared source cache', async () => {
  let calls = 0;
  const load = routeAnalysis.createRouteCrimeLoader({ loadRecords: async () => { calls += 1; return []; } });
  for (const [latitude, longitude] of [[null, 0], ['', 0], [true, 0], [91, 0], [0, -181], [NaN, 0]]) {
    await assert.rejects(load(latitude, longitude));
  }
  assert.equal(calls, 0);
});
