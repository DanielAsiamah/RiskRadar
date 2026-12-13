import assert from 'node:assert/strict';
import test from 'node:test';
import type { RouteGuardRiskSample, RouteIncidentImpact } from '../api/route-guard.ts';
import { evaluateRouteApproachAlert } from './alerts.ts';
import type { RouteLiveData } from './live-data.ts';
import { summarizeRouteProgress } from './progress.ts';

const now = Date.parse('2026-11-05T12:00:00Z');
const routePoints = [
  { latitude: 51.5, longitude: -0.1 },
  { latitude: 51.5, longitude: -0.09 },
];
const samples: RouteGuardRiskSample[] = [
  { pointIndex: 0, ...routePoints[0], score: 20, riskLevel: 'low', basis: 'Historical sample', contributors: [] },
  { pointIndex: 1, ...routePoints[1], score: 20, riskLevel: 'low', basis: 'Historical sample', contributors: [] },
];
const liveData: RouteLiveData = {
  checkedAt: new Date(now).toISOString(),
  scope: 'source-network',
  status: 'limited',
  sources: [{
    sourceId: 'ea',
    provider: 'environment-agency',
    label: 'Environment Agency',
    state: 'healthy',
    lastSuccessAt: new Date(now - 60_000).toISOString(),
    staleAfterMs: 1_800_000,
    coverage: { countries: ['England'], regions: [], kind: 'flood' },
  }],
};
const baseImpact: RouteIncidentImpact = {
  incidentId: 'between-samples',
  distanceToRouteMetres: 0,
  entryAlongMetres: 500,
  closestAlongMetres: 550,
  exitAlongMetres: 600,
  routeLengthMetres: 692,
  incidentAlert: {
    incidentId: 'between-samples',
    version: 1,
    provider: 'environment-agency',
    title: 'Serious flooding',
    locationLabel: 'Midway Road',
    severity: 4,
    verificationLabel: 'Official',
    observedAt: new Date(now - 60_000).toISOString(),
    expiresAt: new Date(now + 3_600_000).toISOString(),
    sourceUrl: 'https://check-for-flooding.service.gov.uk/',
  },
};

function candidate(
  currentLocation: { latitude: number; longitude: number },
  impacts: RouteIncidentImpact[] = [baseImpact],
  alertedKeys: Set<string> = new Set<string>(),
): Parameters<typeof evaluateRouteApproachAlert>[0] {
  const progress = summarizeRouteProgress({
    currentLocation,
    routePoints,
    routeRiskSamples: samples.map((sample) => ({ ...sample, latitude: sample.latitude!, longitude: sample.longitude! })),
  });
  return {
    progress,
    tracking: true,
    provider: 'free-osm',
    accuracyMetres: 10,
    locationTimestamp: now,
    now,
    alertedKeys,
    incidentContext: { currentLocation, routePoints, samples, impacts, liveData },
  };
}

test('isolated corridor fixture alerts between historical samples, deduplicates, escalates, then suppresses behind-route incidents', () => {
  const beforeIncident = { latitude: 51.5, longitude: -0.096 };
  const first = evaluateRouteApproachAlert(candidate(beforeIncident));
  assert.ok(first);
  assert.equal(first.incidentId, 'between-samples');
  assert.match(first.body, /affected route section/i);
  assert.ok(samples.every((sample) => (sample.contributors ?? []).length === 0));

  const alertedKeys = new Set([first.key]);
  assert.equal(evaluateRouteApproachAlert(candidate(beforeIncident, [baseImpact], alertedKeys)), null);

  const escalatedImpact = {
    ...baseImpact,
    incidentAlert: { ...baseImpact.incidentAlert!, version: 2, severity: 5 },
  } satisfies RouteIncidentImpact;
  const escalated = evaluateRouteApproachAlert(candidate(beforeIncident, [escalatedImpact], alertedKeys));
  assert.ok(escalated);
  assert.equal(escalated.level, 'red');

  const pastIncident = { latitude: 51.5, longitude: -0.0905 };
  assert.equal(evaluateRouteApproachAlert(candidate(pastIncident, [escalatedImpact], new Set())), null);
});
