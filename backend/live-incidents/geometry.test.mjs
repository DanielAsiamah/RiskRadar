import test from 'node:test';
import assert from 'node:assert/strict';

import { createRouteGeometryBudget, impactOfGeometryOnRoute } from './geometry.mjs';

const eastWestRoute = [
  { latitude: 51.5, longitude: -0.12 },
  { latitude: 51.5, longitude: -0.10 },
];

test('finds a point incident between sparse historical samples', () => {
  const impact = impactOfGeometryOnRoute(eastWestRoute, {
    type: 'Point', coordinates: [-0.11, 51.5],
  }, 100);

  assert.equal(impact.distanceToRouteMetres, 0);
  assert.ok(impact.closestAlongMetres > 680 && impact.closestAlongMetres < 710);
  assert.ok(impact.entryAlongMetres > 580 && impact.entryAlongMetres < 610);
  assert.ok(impact.exitAlongMetres > 780 && impact.exitAlongMetres < 810);
  assert.ok(impact.routeLengthMetres > 1_380 && impact.routeLengthMetres < 1_400);
});

test('uses the retained bend when ordering an incident along the route', () => {
  const route = [
    { latitude: 51.5, longitude: -0.1 },
    { latitude: 51.51, longitude: -0.1 },
    { latitude: 51.51, longitude: -0.09 },
  ];
  const impact = impactOfGeometryOnRoute(route, {
    type: 'Point', coordinates: [-0.095, 51.51],
  }, 50);

  assert.equal(impact.distanceToRouteMetres, 0);
  assert.ok(impact.closestAlongMetres > 1_440 && impact.closestAlongMetres < 1_470);
  assert.ok(impact.entryAlongMetres < impact.closestAlongMetres);
  assert.ok(impact.exitAlongMetres > impact.closestAlongMetres);
});

test('excludes an incident outside its affected radius', () => {
  const impact = impactOfGeometryOnRoute(eastWestRoute, {
    type: 'Point', coordinates: [-0.11, 51.502],
  }, 100);
  assert.equal(impact, null);
});

test('detects a line crossing between route vertices', () => {
  const impact = impactOfGeometryOnRoute(eastWestRoute, {
    type: 'LineString', coordinates: [[-0.11, 51.49], [-0.11, 51.51]],
  }, 25);

  assert.equal(impact.distanceToRouteMetres, 0);
  assert.ok(impact.closestAlongMetres > 680 && impact.closestAlongMetres < 710);
  assert.ok(impact.entryAlongMetres < impact.closestAlongMetres);
  assert.ok(impact.exitAlongMetres > impact.closestAlongMetres);
});

test('keeps the full affected interval beside a parallel line corridor', () => {
  const impact = impactOfGeometryOnRoute(eastWestRoute, {
    type: 'LineString', coordinates: [[-0.12, 51.5005], [-0.10, 51.5005]],
  }, 100);

  assert.equal(impact.distanceToRouteMetres, 56);
  assert.equal(impact.sections.length, 1);
  assert.equal(impact.sections[0].entryAlongMetres, 0);
  assert.equal(impact.sections[0].exitAlongMetres, impact.routeLengthMetres);
});

test('returns separate sections when a route encounters one incident twice', () => {
  const repeatedRoute = [
    { latitude: 51.5, longitude: -0.12 }, { latitude: 51.5, longitude: -0.10 },
    { latitude: 51.52, longitude: -0.10 }, { latitude: 51.52, longitude: -0.12 },
    { latitude: 51.5, longitude: -0.12 }, { latitude: 51.5, longitude: -0.10 },
  ];
  const impact = impactOfGeometryOnRoute(repeatedRoute, {
    type: 'Point', coordinates: [-0.11, 51.5],
  }, 100);

  assert.equal(impact.sections.length, 2);
  assert.ok(impact.sections[1].entryAlongMetres > impact.sections[0].exitAlongMetres + 5_000);
});

test('caps repeated affected sections and reports explicit truncation', () => {
  const repeatedRoute = Array.from({ length: 203 }, (_, index) => ({
    latitude: 51.5,
    longitude: index % 2 === 0 ? -0.12 : -0.10,
  }));
  const impact = impactOfGeometryOnRoute(repeatedRoute, {
    type: 'Point', coordinates: [-0.11, 51.5],
  }, 100);

  assert.equal(impact.sections.length, 100);
  assert.equal(impact.sectionsTruncated, true);
});

test('detects the affected interval through a polygon', () => {
  const impact = impactOfGeometryOnRoute(eastWestRoute, {
    type: 'Polygon', coordinates: [[
      [-0.112, 51.499], [-0.108, 51.499], [-0.108, 51.501],
      [-0.112, 51.501], [-0.112, 51.499],
    ]],
  }, 20);

  assert.equal(impact.distanceToRouteMetres, 0);
  assert.ok(impact.entryAlongMetres > 530 && impact.entryAlongMetres < 570);
  assert.ok(impact.exitAlongMetres > 840 && impact.exitAlongMetres < 860);
});

test('treats a route wholly inside a large polygon as a zero-distance match', () => {
  const impact = impactOfGeometryOnRoute(eastWestRoute, {
    type: 'Polygon', coordinates: [[
      [-0.14, 51.48], [-0.08, 51.48], [-0.08, 51.52],
      [-0.14, 51.52], [-0.14, 51.48],
    ]],
  }, 20);

  assert.equal(impact.distanceToRouteMetres, 0);
  assert.equal(impact.entryAlongMetres, 0);
  assert.equal(impact.exitAlongMetres, impact.routeLengthMetres);
});

test('rejects malformed and oversized route shapes', () => {
  const point = { type: 'Point', coordinates: [-0.11, 51.5] };
  assert.throws(() => impactOfGeometryOnRoute([{ latitude: 51.5, longitude: -0.12 }], point, 100), /at least two/);
  assert.throws(() => impactOfGeometryOnRoute([
    { latitude: null, longitude: -0.12 }, { latitude: 51.5, longitude: -0.1 },
  ], point, 100), /finite latitude and longitude/);
  assert.throws(() => impactOfGeometryOnRoute(Array.from({ length: 5001 }, (_, index) => ({
    latitude: 51.5, longitude: -0.12 + index / 1_000_000,
  })), point, 100), /more than 5,000/);
  assert.throws(() => impactOfGeometryOnRoute(eastWestRoute, point, 0), /positive/);
});

test('rejects route and incident shapes that exceed the geometry work budget', () => {
  const route = Array.from({ length: 100 }, (_, index) => ({
    latitude: 51.5, longitude: -0.12 + index / 1_000_000,
  }));
  const line = { type: 'LineString', coordinates: Array.from({ length: 20 }, (_, index) => [
    -0.12 + index / 100_000, 51.501,
  ]) };
  assert.throws(() => impactOfGeometryOnRoute(route, line, 100, {
    budget: createRouteGeometryBudget(1000),
  }), /1,000 work units/);
});
