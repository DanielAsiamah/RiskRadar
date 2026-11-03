# Route Geometry Fidelity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox syntax for tracking.

**Goal:** Preserve the real provider polyline used by the map, GPS projection and saved journeys instead of replacing bends with an arbitrary 80-point shape.

**Architecture:** Validate and retain provider coordinates before the existing, separate twelve-point historical sampling pass. Keep the same geometry in foreground and background sessions, with explicit size limits rather than silently reducing fidelity. This is a prerequisite for the approved continuous route/incident intersection work, not completion of that work or the overall app.

**Tech Stack:** Existing Node ESM backend, TypeScript Expo client and Node test runner. No new dependencies or paid API calls.

**Spec:** `docs/superpowers/specs/2026-08-27-riskradar-live-safety-network-design.md`, Route Impact and Rerouting.

## Global Constraints

- Preserve the existing UI, free walking/driving provider and no-Google-billing behaviour.
- Keep historical analysis to at most twelve samples per scan.
- Retain up to 5,000 provider points, with existing six-decimal coordinate normalisation. Reject larger shapes explicitly; never silently replace a real path with chords or mock geometry.
- Saved native sessions accept the same point limit and a bounded two-million-character payload. Existing sessions remain compatible.
- No new claim of continuous incident coverage, turn-by-turn navigation, physical-device delivery or production readiness.

## Review Focus

- Sharp bends hidden by uniform downsampling must survive the route response.
- Dense but valid routes must remain restorable in native background state.
- Invalid, malformed and oversized provider data must fail before historical API requests.
- More geometry must not increase police API sampling or paid quota consumption.
- The real browser route must still render and support GPS recovery and stopping.

### Task 1: Preserve The Provider Shape End To End

**Files:** `backend/route-guard.mjs`, `backend/route-guard.test.mjs`, `route-guard/background-storage.ts`, `route-guard/background-storage.test.ts`, `INSTALL.md`, `docs/IMPLEMENTATION_STATUS.md`.

**Interfaces:** Existing `createFreeRouteGuardScan()` returns its original route coordinates with index/label fields, not an 80-point subset. `parseRouteBackgroundState()` retains the full bounded shape. No request or response field is removed.

- [x] Add a failing scan test with more than 80 points and a sharp detour, proving retained coordinates and at most twelve historical calls.
- [x] Add failing malformed/oversized provider tests proving no historical calls occur before rejection.
- [x] Add a failing saved-session round-trip test with 5,000 points, plus rejection at 5,001 and the payload bound.
- [x] Replace arbitrary downsampling with bounded coordinate validation and align saved-session limits.
- [x] Run focused tests, `npm test`, web export/credential scan, and the real-provider browser smoke check. Inspect mobile output.
- [ ] Review the diff, document evidence and limits, commit and push the verified checkpoint to the user-requested `Macbook` branch.

## Following Work

Continuous geometry/incident intersections, along-route entry and exit distances, exposure summaries and interval-based approach alerts remain required. The current twelve historical samples must not be described as full live corridor coverage. Long routes exceeding the explicit geometry limit will need a bounded, fidelity-preserving transport strategy rather than silently dropping vertices.
