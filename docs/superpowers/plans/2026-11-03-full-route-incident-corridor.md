# Full Route Incident Corridor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Detect eligible live incidents anywhere along the retained route geometry and warn foreground or background journeys as the user approaches the affected interval.

**Architecture:** Keep the twelve historical crime samples unchanged and send a separately bounded route polyline to `/api/live-risk`. The backend queries the live-incident store once for that corridor, calculates deterministic entry/closest/exit distances against incident geometry, and returns public impact records. Foreground and native background monitoring persist and evaluate those records against GPS progress using the same alert policy.

**Tech Stack:** Node ESM backend, TypeScript Expo client, existing GeoJSON/live-incident contracts and Node test runner. No new dependency or paid map request.

**Spec:** `docs/superpowers/specs/2026-08-27-riskradar-live-safety-network-design.md`, especially Route Impact and Rerouting.

## Global Constraints

- Accept 2-5,000 validated route points independently of the existing 1-12 historical samples.
- Bound request payloads, candidate counts and geometry work; reject malformed or oversized input instead of truncating the route silently.
- Preserve null/unknown historical readings and never fabricate a numeric risk score for a corridor-only incident.
- Return only public incident fields and backend-authorised alert evidence.
- Foreground and background use the same impact parser, freshness checks, 500-metre approach window and duplicate/escalation policy.
- Preserve current UI styling, free OSM routing and zero Google requests.

## Review Focus

- An incident centred between historical samples must be detected and alertable.
- A route that passes near but outside `affectedRadiusMetres` must not be marked affected.
- Polygon/line crossings, route bends and incidents behind the traveller must produce correct along-route ordering.
- More than 100 matching incidents and malformed/oversized geometry must be disclosed or rejected, never presented as complete coverage.
- Stale providers, expired evidence, cancelled refreshes and restored background sessions must not issue unsafe or duplicate alerts.

---

### Task 1: Deterministic Route/Geometry Impact Engine

**Files:**
- Modify: `backend/live-incidents/geometry.mjs`
- Modify: `backend/live-incidents/geometry.test.mjs`

**Interfaces:**
- Produces: `impactOfGeometryOnRoute(routePoints, geometry, affectedRadiusMetres)` returning `null` or frozen `{ distanceToRouteMetres, entryAlongMetres, closestAlongMetres, exitAlongMetres, routeLengthMetres }`.
- Consumes: valid latitude/longitude route points, supported GeoJSON and a finite positive radius.

- [x] Add failing tests for a point between sparse samples, a sharp route bend, outside-radius exclusion, line crossing, polygon containment, and malformed/oversized routes.
- [x] Implement bounded route normalization, cumulative length and segment-to-geometry distance/ordering without reducing provider vertices.
- [x] Run `node --test backend/live-incidents/geometry.test.mjs`; expect all tests to pass.
- [x] Commit the geometry engine.

### Task 2: Corridor Query And Live-Risk API Contract

**Files:**
- Modify: `backend/live-incidents/memory-store.mjs`
- Modify: `backend/live-incidents/memory-store.test.mjs`
- Modify: `backend/live-incidents/risk-overlay.mjs`
- Modify: `backend/live-incidents/routes.mjs`
- Modify: `backend/live-incidents/routes.test.mjs`

**Interfaces:**
- Produces: store `listPublicRouteIncidents({ routePoints, limit, calculatedAt })` with `incidents` and `truncated`; `/api/live-risk` accepts `routePoints` with `routeSamples` and returns `incidentImpacts` plus coverage metadata.
- Consumes: Task 1 impact records; existing public incident and `incidentApproachEvidence` policy.

- [x] Add failing store tests proving whole-corridor matching, ordering, expiry filtering, affected-radius exclusion and explicit truncation.
- [x] Add failing API tests for 2-5,000 points, body bounds, between-sample incidents, public-only fields and unchanged twelve-sample analysis.
- [x] Implement the bounded store query and public impact/evidence mapper, keeping sample-based numeric risk unchanged.
- [x] Run focused memory-store, risk-overlay and route tests; expect all to pass.
- [x] Commit the backend corridor contract.

### Task 3: Foreground And Background Corridor Alerts

**Files:**
- Modify: `api/route-guard.ts`
- Modify: `route-guard/refresh.ts`
- Modify: `route-guard/refresh.test.ts`
- Modify: `route-guard/incident-alerts.ts`
- Modify: `route-guard/incident-alerts.test.ts`
- Modify: `route-guard/background.ts`
- Modify: `route-guard/background-device.ts`
- Modify: `route-guard/background.test.ts`
- Modify: `route-guard/background-storage.ts`
- Modify: `route-guard/background-storage.test.ts`
- Modify: `components/RouteGuard.tsx`

**Interfaces:**
- Consumes: Task 2 `incidentImpacts` and coverage metadata.
- Produces: validated `routeIncidentImpacts` persisted in `RouteGuardScan`; `refreshRouteGuardRisk(route, signal)` sends both full geometry and samples; shared evaluator uses impact entry/exit rather than sample contributors.

- [ ] Add failing parser/evaluator tests for ahead, currently inside, behind, stale source, expiry, duplicate suppression, escalation and malformed impact records.
- [ ] Send full route geometry on foreground/background refresh and validate returned impacts before replacing saved state.
- [ ] Update the shared alert evaluator and incident markers to use corridor impacts while leaving score alerts sample-based.
- [ ] Run focused route-guard tests and typecheck; expect all to pass.
- [ ] Commit shared journey alert integration.

### Task 4: Runtime Proof And Documentation

**Files:**
- Modify: `INSTALL.md`
- Modify: `docs/IMPLEMENTATION_STATUS.md`
- Modify: this plan checklist

**Interfaces:** Existing Route Guard UI and local browser harness.

- [ ] Run `npm test` and `npm run build:web`; expect typecheck, all tests, export and credential scan to pass.
- [ ] Run a real free-provider route in the browser and verify route rendering, live refresh, GPS loss/recovery, off-route/rejoin and stop on mobile and desktop.
- [ ] Run an isolated corridor fixture with an eligible incident between historical samples; verify one approach alert, no duplicate, behind-route suppression and escalation.
- [ ] Document exact coverage, limits and remaining physical-device/production gaps without claiming guaranteed safety.
- [ ] Review, commit, push `Macbook`, and verify the remote SHA.
