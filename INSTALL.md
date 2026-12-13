# RiskRadar Install And Deploy

This project is an Expo app with a lightweight Node backend that proxies public UK crime and postcode APIs.

## Requirements

- Node.js 22.13 or newer
- npm
- Expo Go on a phone, or an Android/iOS simulator

## Local install

```powershell
cd C:\Users\china\.gemini\antigravity\scratch\riskradar-expo
npm install
```

Enable the repository push guard once after cloning. It blocks `git push` whenever staged, unstaged, or untracked files have not been committed:

```powershell
npm run setup:git-hooks
```

Use the same command after cloning the repository on macOS. Git will then run the tracked `.githooks/pre-push` check before every push.

## Run locally

### Test Route Guard without Supabase

From the cloned repository on macOS or Windows:

```sh
npm run start:local
```

This builds the website, then starts it at `http://localhost:3001`. Keep the terminal running and open **Route Guard** from the home screen. The **LOCAL DEV** label confirms development access. Routes and available risk readings use real public sources; unavailable readings remain unknown. No payment, Google key, or fake subscription is needed, and these scans do not consume a paid allowance.

The launcher binds to `127.0.0.1` and enables development access only for direct, same-origin requests on this computer. It refuses `NODE_ENV=production`. Do not expose it through a tunnel or reverse proxy. This mode does not enable access from a phone; deployed/native testing needs configured account access and a reachable API. Public routing limits still apply.

For normal account-gated operation, use the commands below instead. `npm run api` does not enable development access.

### Expo or normal website operation

Open two terminals.

Terminal 1:

```powershell
cd C:\Users\china\.gemini\antigravity\scratch\riskradar-expo
npm run api
```

On macOS, use the repo path you cloned, for example:

```bash
cd /Users/danielblackman/RiskRadar
npm run api
```

Terminal 2:

```powershell
cd C:\Users\china\.gemini\antigravity\scratch\riskradar-expo
npm run start
```

On macOS:

```bash
cd /Users/danielblackman/RiskRadar
npm run start
```

If you want the production-style website only, build the web bundle first and then run the backend:

```powershell
cd C:\Users\china\.gemini\antigravity\scratch\riskradar-expo
npm run build:web
npm run api
```

Then open `http://localhost:3001`.

Quick backend checks after `npm run api`:

```bash
curl http://127.0.0.1:3001/ready
curl http://127.0.0.1:3001/api/route-guard/status
```

`/api/route-guard/status` should report `ready: true`, the active provider, 100 included Route Guard scans per month, and `google.required: false`. Route Guard currently defaults to free backend routing (`ROUTE_PROVIDER=free-osm` in the server) and does not need `GOOGLE_MAPS_API_KEY`.

Example Route Guard scan while `npm run start:local` is running (macOS shell):

```bash
curl -X POST http://127.0.0.1:3001/api/route-guard \
  -H "Content-Type: application/json" \
  --data '{"start":"SE10 8EP","destination":"London Bridge","travelMode":"walking","entitlement":"pro","routeScansUsed":0}'
```

The response should include `provider: "free-osm"`, `googleRequestMade: false`, route points, sampled risk scores, and anonymised context labels such as Police.uk-style "On or near..." areas when available. Real provider geometry is retained for map drawing and GPS projection up to 5,000 points; it is not reduced to the twelve historical-risk samples. A larger shape is rejected with `ROUTE_GEOMETRY_TOO_LARGE` so the app never silently replaces bends with straight chords. Routing failures return an error, never generated fallback geometry. Mock routes require explicit `ROUTE_PROVIDER=mock` configuration and must not be used for real journeys.

Outside explicit local development access, scans require a bearer token verified against Supabase and an active, unexpired subscription belonging to that user. The request body's `entitlement` field never authorizes access. Missing membership configuration returns 503, unsigned requests return 401, and missing/expired subscriptions return 403. Monthly usage is still client-maintained; persistent server-side quota accounting remains required before a paid public launch.

Unavailable route readings use `score: null` and `riskLevel: "unknown"`, shown in grey. An incomplete route has no overall numerical score; known elevated sections can still be shown. Each route baseline lookup has a 10-second response deadline and uses one crime-data lookup rather than generating a full area report. Existing shared upstream requests may finish populating the cache after the deadline. Start live position to retry readings through periodic refresh. Unknown risk does not mean low risk. The scan client allows up to 60 seconds for geocoding, queued routing, and risk lookup combined.

Nearby route samples share pending or recently completed crime-data responses only when the requested point's entire 900-metre context circle fits within a conservative 1,600-metre source circle. The [Police.uk point endpoint](https://data.police.uk/docs/method/crime-street/) returns a one-mile radius of anonymised records. Each sample still filters and scores its own original 400-metre local and 900-metre context areas; scores and locations are not copied between samples. This per-process sharing cache holds at most 24 responses for 60 seconds after completion, on top of the existing upstream cache. Failed or malformed shared loads are removed, and a full pending cache returns unavailable rather than inventing a reading. This reduces overlapping requests, but is not a global rate limiter: long routes, multiple users and upstream outages can still leave readings unknown.

Walking uses the dedicated FOSSGIS/OSRM pedestrian service, while driving uses its car service. The backend serializes routing requests with at least 1.1 seconds between starts and accepts at most three pending routing requests per process. This public service is for light use, not unlimited production capacity. Review the [provider usage policy](https://routing.openstreetmap.de/about.html) before deployment; multiple backend processes need a shared rate limit or a self-hosted routing service. The route-source panel includes attribution and the required map-correction link. Transit remains a disclosed walking-corridor estimate, not a bus or train itinerary.

### Test Route Guard approach alerts

1. Open Route Guard with PRO access or localhost development access, enter a start and destination, and scan a route.
2. Select **Enable browser alerts** to request optional browser notification permission.
3. Select **Start live position** and allow location access. Use HTTPS on a phone; localhost is suitable for testing on the computer itself.
4. Keep the page open. An amber or red sample within 500 metres ahead along the route triggers an on-screen journey alert with its road/context, score, distance, and explanation. Supported browsers also receive a notification when permission is granted.
5. To reproduce a warning without travelling, use browser developer tools to override geolocation to a position just before an elevated sample on the scanned route.

Approach alerts require a GPS reading no older than 30 seconds with accuracy of 100 metres or better. Each sample/severity alerts once per scanned route; escalation from amber to red can alert again. Pausing tracking, leaving the route, or receiving mock routing suppresses approach alerts. Scanning a new route stops tracking until you restart it.

Temporary browser GPS unavailability or timeouts keep the location watch alive. The status changes to **Waiting for location**, clears the stale score/distance from the approach card, and pauses new alerts until a fresh fix arrives. Denied permission stops the watch. Re-enable access and select **Start live position** to restart after a permission denial.

Browser banners may be unavailable even after permission is granted, so the latest alert remains visible in the page. This foreground website feature does not promise alerts with the page closed or the phone locked.

During live position tracking, real routes refresh their risk samples immediately and one minute after each completed request using `POST /api/live-risk`. Refreshes do not request another route or consume the route-scan allowance. The map, scores, and hotzones update together, and the page shows the last successful check time. Failed refreshes retain the last reading, pause new approach alerts, and retry automatically. Stopping tracking or replacing a route cancels its pending refresh. Public source coverage and publication delays still apply; this is not a feed of all crimes as they happen.

Initial real scans and live-risk updates include `liveData`: a source-network snapshot with `checkedAt`, `status`, and named sources with their declared geography, hazard category, last successful check, and freshness threshold. `limited` means at least one named feed is fresh, not that the whole route or UK is covered. `unavailable` means no current source check could be confirmed. Route Guard exposes these details separately from historical scores. Source freshness ages out on API reads and while the screen remains open; missing metadata from an older server is not interpreted as an all-clear. Known incident warnings remain visible during a source outage.

Route refreshes isolate missing or malformed historical baselines per section. Those readings explicitly return `dataAvailable: false` with null scores and an `unknown` risk level, while valid sections continue updating. Any missing section withholds the overall route score. Independently reported incident markers remain visible even when a baseline is missing, without inventing a numeric score or score-based alert for that section. A later successful refresh restores the reading automatically. Invalid requests return HTTP 400; a failed incident-store request or point-analysis upstream failure returns a sanitized HTTP 502/504 and preserves the prior client reading while retrying.

Incident approach alerts are separate from numeric crime-score warnings. A published, active/updated official or corroborated incident with severity 3-5, a precise affected area/road segment, and backend major-alert authority can warn up to 500 metres before the user enters its next affected route interval, or while the user is inside it, even when historical scores are unknown. The incident must be unexpired and recently observed, its named provider must still be fresh, and the GPS fix must be recent and accurate. Live refresh sends every retained provider route point, up to 5,000, while the historical score pass remains capped at twelve samples. The backend intersects point, line, polygon and multipolygon incidents with the complete route and returns up to 100 separate entry/closest/exit sections per incident, so parallel corridors and repeated encounters do not become one misleading span. Routine incident-version updates do not repeat the warning; a severity increase may notify again, and passed sections are suppressed. The journey alert includes the source, last observation time and an HTTPS source link when available. Foreground and saved native background journeys share this rule and retain up to 500 deduplication keys; it does not establish locked-screen delivery or add server push. A web journey still requires keeping Route Guard open.

Full-route incident results are capped at 100 public matches per refresh. At most 500 active incidents are considered, and route/geometry calculations share a one-million-work-unit request budget that counts segment checks and polygon containment work. The response reports `coverage.mode: "full-route"`, `candidateLimit: 100`, and `truncated`; the Route Guard screen warns whenever the result, section, candidate, or work budget made coverage incomplete. These limits bound local processing but do not provide a production-scale spatial index. Live incidents are still held in this backend's memory, so production requires durable shared storage, scheduled ingestion, server push, and real-device background/locked-screen verification. Full-route geometry means every retained point is checked against the incidents examined within the disclosed limits; it does not mean every real-world incident is known or that a route is guaranteed safe.

Successful route refreshes also show validated live incidents whose affected geometry intersects the full route, including matches between historical score samples. Select a coloured incident marker for its location, source, verification label, update time, and official source link. Nearby incidents outside their affected radius are excluded from this route overlay. A failed refresh retains the last successful overlay; a new route clears it. Native background route sessions retain validated incident markers and corridor intervals when the app resumes.

Route Guard supports foreground iOS and Android location through Expo. Select **Use current location**, allow foreground location permission, scan a route, then start live position. **Enable device alerts** requests local-notification permission; denied permission still allows on-screen alerts. Foreground live position requires keeping Route Guard visible. Pending foreground permission requests and late location callbacks are discarded when a route watcher is stopped or the screen closes.

The map initially fits the scanned route. During tracking it follows your position and preserves your chosen zoom on subsequent GPS updates. Dragging the map or selecting **Explore map** pauses following without stopping tracking or alerts. Select **Follow my position** to centre on your position again.

For background route monitoring, use an installed native or development build, scan a real route, and select **Start background route**. Allow both foreground and background location access. The app stores one route session on the device for up to four hours and registers a dedicated Expo location task. Android shows a foreground-service notification; iOS shows its background location indicator. The task owns risk refresh and notifications while enabled, and the screen reads its saved location, risk updates, warning, and latest alert. Reopening Route Guard restores an active session. **Stop background route**, **Stop live position**, or starting another route disables the saved session and stops the OS task. An expired session stops on the next task wake or screen check.

Background timing and locked-screen delivery depend on OS permissions, battery policies, connectivity, and device behaviour. Force-quitting can prevent task delivery. Expo Go is not a substitute for testing this path in a native build. Real-device lock/unlock, app restart, permission revocation, expiry, and stop-during-refresh testing remains required before treating background Route Guard as production-ready.

### Live Radar local notes

- `Scan My Current Location Now` works with foreground location permission.
- A successful scan opens the live incident map around the latest in-memory GPS coordinate. Current incident markers use severity colours, show the affected radius, provider, confidence label, location precision, source update time, and an HTTPS official-source link when supplied.
- `Start Journey Radar` on the web is free and starts a keep-open session without Supabase. Keep the page open to monitor your current area; closing or reloading it stops the session.
- While Live Radar is active, the map requests `/api/live-incidents` every 60 seconds for a bounded 10 km view. A failed refresh leaves the last successful layer visible and shows a coverage warning rather than claiming the area is clear.
- Native background Live Radar is a Premium feature and requires foreground and background location permission. Notification permission is needed for device banners, but denied notifications do not block local status and alert-history updates.
- Native background Live Radar also requires a development build or standalone app. Expo Go is not enough for this path.
- Native background scans must be able to reach the RiskRadar backend. Set `EXPO_PUBLIC_API_BASE_URL` to the deployed API URL, or to the computer's LAN URL while testing on a phone.
- RiskRadar still runs without Supabase or Stripe configured. Public search, maps, and local intelligence remain available while membership features stay in a controlled fallback state.
- Live Radar is informational area intelligence, not an emergency service or guaranteed-safety system.
- The backend starts a free England-only Environment Agency flood poll every 15 minutes. Its live history is intentionally in memory for local development, so it clears whenever `npm run api` restarts. Set `LIVE_INGESTION_AUTOSTART=false` to turn off automatic polling.
- A repeated current official warning renews its last-observed time and provider-derived expiry without adding a duplicate version or alert event. Environment Agency HTTP 304 responses reconfirm warnings only against the matching cached snapshot; a restarted adapter with only a saved cursor requests the full list. Superseded evidence and failed polls cannot freshen warnings. A partial flood snapshot with failed area lookups cannot resolve omitted incidents as absent. Expiry is still determined by each provider adapter; this does not establish continuous coverage during an outage.
- London road and transport disruptions use TfL's official Unified API every five minutes when `TFL_APP_KEY` is configured on the backend. TfL registration and the standard 500-requests-per-minute product are free at `https://api-portal.tfl.gov.uk/`. Put the resulting key in the backend `.env` as `TFL_APP_KEY=...`; never use `EXPO_PUBLIC_TFL_APP_KEY` or place the key in app code. Without the key, the app continues working and reports TfL as `not-configured` rather than showing fake or fixture incidents.
- `GET /api/live-incidents?lat=51.4062&lng=0.0186` returns the current public live layer, while `GET /api/live-incidents/:id` returns its allow-listed history. `GET /api/live-source-status` shows source coverage and freshness. `POST /api/live-risk` accepts a postcode, coordinate, or up to 12 route samples and combines named current incidents with the existing historical score.
- `POST /api/internal/live-ingestion/run` is an operator endpoint. It is disabled unless `LIVE_INGESTION_SECRET` is at least 32 characters, and accepts that value only in `x-live-ingestion-secret`.

To test the live map on web:

1. Leave `npm run api` running until the terminal reports the Environment Agency poll result.
2. Start Expo with `npm run start`, open the web URL, then open **Live Radar**.
3. Select **Scan My Current Location Now** and allow location access.
4. Confirm the map marks your latest position and reports either named current incidents or an honest connected-source empty/limited state.
5. If an incident is shown, open its card and confirm **Open official source** launches only an HTTPS source page.

To verify TfL without exposing the key:

```bash
curl http://127.0.0.1:3001/api/live-source-status
```

Find `tfl-disruptions-london` in `sources`. With a valid backend key it moves from `enabled` to `healthy` after a successful poll and reports London-only transport coverage. The public response and web bundle must never contain `TFL_APP_KEY` or its value. TfL records are current operational disruptions, not live police reports, and records without usable official coordinates are not mapped.

For iOS or Android, use a development or installed build, set `EXPO_PUBLIC_API_BASE_URL` to a backend URL the phone can reach, and repeat the same foreground test. Expo Go can preview foreground screens but is not proof of native background delivery. Exact GPS coordinates used by the live map remain in memory and are not added to the persisted Live Radar store; after an app restart, run a fresh location scan.

Optional:

```powershell
npm run android
```

Smoke-test the backend after it boots:

```powershell
cd C:\Users\china\.gemini\antigravity\scratch\riskradar-expo
npm run api:smoke
```

Check which crime-data provider the backend is using:

```powershell
cd C:\Users\china\.gemini\antigravity\scratch\riskradar-expo
npm run api:crime-source-check
```

Summarize imported local snapshot coverage:

```powershell
cd C:\Users\china\.gemini\antigravity\scratch\riskradar-expo
npm run api:crime-dataset-summary
```

Inspect score-calibration bands from imported snapshot data:

```powershell
cd C:\Users\china\.gemini\antigravity\scratch\riskradar-expo
npm run api:crime-score-calibration
```

Wait for readiness and then run the full smoke check:

```powershell
cd C:\Users\china\.gemini\antigravity\scratch\riskradar-expo
npm run api:verify
```

`npm run api:verify` now auto-starts the local backend on `127.0.0.1:3001` if it is not already running, so it can be used as a one-command local backend verification pass.

## Backend public deploy

### Option 1: Docker

Build the combined web app and API image from the repo root:

```powershell
cd C:\Users\china\.gemini\antigravity\scratch\riskradar-expo
docker build -t riskradar-api .
```

Run it locally or on any VPS/container host:

```powershell
docker run --rm -p 3001:3001 --env-file .env.example riskradar-api
```

Health check:

```powershell
curl http://127.0.0.1:3001/health
```

Readiness check:

```powershell
curl http://127.0.0.1:3001/ready
```

### Option 2: Render

This repo includes [render.yaml](C:/Users/china/.gemini/antigravity/scratch/riskradar-expo/render.yaml) for one public service that hosts both the Expo web app and backend API. The Docker build exports the frontend, and the Node server serves it from `/` while API routes remain under `/api/*`.

1. Create a new Render Blueprint from this repository.
2. Set `CORS_ALLOW_ORIGIN` to the service URL, or leave `*` while testing.
3. Deploy the `riskradar-api` service. It now serves both the app and API despite the existing service name.
4. Open the service URL to use the web app. No separate frontend host or `EXPO_PUBLIC_API_BASE_URL` is required.
5. Set `RISKRADAR_SMOKE_BASE_URL` to that backend URL and run `npm run api:smoke` as a release sanity check.
6. Optionally set `RISKRADAR_PREWARM_BASE_URL` and run `npm run api:prewarm` to warm common backend responses immediately after deploy.
7. Check `/health` after prewarm to confirm `analysisCache.stats` and scoped unified endpoint cache activity are moving as expected.

### Embed on a website

The deployed app is available at `/embed` as well as `/`. Set `EMBED_ALLOW_ORIGINS` to a comma-separated list of websites allowed to place RiskRadar in an iframe. Same-origin framing is always allowed; external websites are blocked unless listed.

```env
EMBED_ALLOW_ORIGINS=https://www.yourwebsite.com,https://*.yourwebsite.com
```

Then add this to your website, replacing the hostname with your deployment URL:

```html
<iframe
  src="https://riskradar.example.com/embed"
  title="RiskRadar UK crime explorer"
  loading="lazy"
  allow="geolocation"
  style="width:100%;min-height:820px;border:0;border-radius:24px"
></iframe>
```

### Environment template

Use [.env.example](C:/Users/china/.gemini/antigravity/scratch/riskradar-expo/.env.example) as the starting point for production configuration.

`MONTHLY_FETCH_CONCURRENCY` controls how many historical police-data months are requested at once. The default is `2`, and the backend enforces a range of `1` to `4` to avoid overwhelming the public API. Trend responses include `dataQuality` plus `dataAvailable` on every monthly point; failed months are excluded from trend calculations instead of being treated as zero-crime months.

Postcode, point, and polygon analysis responses include `crimeData.dataFreshness`. This reports `high`, `medium`, `low`, or `unavailable` confidence, the public publication lag in calendar months, and whether the analysed month matches the latest month advertised by Police.uk. A high label means the result matches the latest public monthly release; it does not mean the incidents are live.

The same analysis responses include `recentSpike`. RiskRadar compares the newest usable month with the previous three usable months and requires both a percentage increase and a minimum incident delta. This avoids presenting tiny low-volume movements as meaningful spikes. Total crime, violent crime, anti-social behaviour, and robbery use separate minimum-delta thresholds.

### Storage mode

The backend now supports two state persistence modes:

- `STATE_DRIVER=json`
  Default mode using JSON files in `RISKRADAR_DATA_DIR`
- `STATE_DRIVER=sqlite`
  Stores upstream cache, snapshots, saved presets, and analysis cache in one SQLite database file defined by `SQLITE_STATE_FILE`

SQLite mode keeps the same frontend/API contract and passed local restart testing here, but Node `v22` still marks `node:sqlite` as experimental.

If you are switching an existing backend from `json` to `sqlite`, leave `SQLITE_BOOTSTRAP_FROM_JSON=true` for the first boot. That lets the backend import the current JSON upstream cache, snapshots, presets, and analysis-cache data into SQLite automatically when the database is still empty.

### Crime data source mode

The backend can now serve crime records from either:

- `CRIME_SOURCE_MODE=api`
  Default mode. Crimes are requested live from `data.police.uk`.
- `CRIME_SOURCE_MODE=files`
  Reads local UK police monthly street-level CSV snapshots from `CRIME_DATA_ROOT`.

This is useful if you want a faster or more deployable public setup that is less dependent on the live upstream police API.

Expected local file layout:

```text
backend/data/police/
  2026-05/
    2026-05-metropolitan-street.csv
    2026-05-city-of-london-street.csv
  2026-04/
    2026-04-metropolitan-street.csv
```

The loader scans recursively for files whose path includes a `YYYY-MM` month and `street.csv`.

Example:

```powershell
$env:CRIME_SOURCE_MODE='files'
$env:CRIME_DATA_ROOT='C:\crime-data-uk'
npm run api
```

If local files are present but incomplete, leave `CRIME_SOURCE_FALLBACK_TO_API=true` so the backend can fall back to the live police API for missing months.

To import downloaded monthly police CSV snapshots into the backend layout:

```powershell
cd C:\Users\china\.gemini\antigravity\scratch\riskradar-expo
npm run api:import-crime-snapshots -- --source C:\crime-downloads --clean
```

That command scans recursively for `street.csv` files whose path contains a `YYYY-MM` month, copies them into the backend data layout, and writes `manifest.json` inside the target crime-data root.

If you want to import into a different target folder:

```powershell
cd C:\Users\china\.gemini\antigravity\scratch\riskradar-expo
npm run api:import-crime-snapshots -- --source C:\crime-downloads --target C:\crime-data-uk --clean
```

You can also inspect the active provider from:

- `GET /api/crime-source-status`
- `GET /api/crime-dataset-summary`
- `GET /api/crime-score-calibration`
- `GET /health`
  - `storage.crimeSource`

Optional summary query parameters:

- `month=YYYY-MM`
- `monthLimit=6`

### Backend state portability

The backend now supports protected state export/import/clear operations when `ADMIN_API_KEY` is set. This makes it much easier to:

- migrate cache and saved backend state between hosts
- clear only the stores you want after bad or stale data
- inspect what is currently persisted without logging into the machine

Example export:

```powershell
curl -H "x-api-key: YOUR_ADMIN_KEY" http://127.0.0.1:3001/api/admin/state-export
```

Full export including upstream cache only when needed:

```powershell
curl -H "x-api-key: YOUR_ADMIN_KEY" "http://127.0.0.1:3001/api/admin/state-export?includeUpstreamCache=true"
```

## How the app connects

- The Expo front end auto-detects the local dev host and talks to the backend on port `3001`
- You can override the backend base URL with:
  - `EXPO_PUBLIC_API_BASE_URL`
- A production web build uses its own origin automatically when this variable is not set.
- You can override the backend port with:
  - `EXPO_PUBLIC_API_PORT`

For a web-only local run, `npm run build:web` followed by `npm run api` serves the site and API together from `http://localhost:3001`.

## Backend endpoints

- `GET /api/docs`
  Returns a machine-readable catalogue of every public API operation, its purpose, access level, and expected input.

- `GET /api/account`
  Returns the signed-in member entitlement view, including Premium status and billing state.

- `GET /api/alert-preferences`
  Returns the signed-in Premium member's monthly alert settings and delivery email.

- `PUT /api/alert-preferences`
  Updates the signed-in Premium member's monthly alert settings.
  - Body:
    ```json
    {
      "monthlyEmailEnabled": true,
      "categoryChangeEnabled": true,
      "volumeChangeEnabled": false
    }
    ```

- `GET /api/dashboard`
  Returns the Premium dashboard view for watched postcodes, including the current monthly briefing, available places, and the selected place when `watchId` is supplied.

- `GET /api/reports/:watchId`
  Returns a private Premium report for one watched postcode, including the published data month, twelve-month trend, category changes, hotspot roads, official evidence links, and the printable disclosure copy.

- `GET /api/reports/:watchId/share`
  Creates a signed share link for one Premium report owned by the signed-in member.

- `GET /api/report-share`
  Returns a public shared report view from a signed share token.
  - Query parameter:
    - `token`

- `POST /api/billing/checkout-reference`
  Creates a signed Stripe checkout URL for the signed-in member.

- `POST /api/billing/customer-portal`
  Creates a Stripe customer-portal session for the signed-in member.

- `POST /api/billing/webhook`
  Receives Stripe webhook events that activate, update, or revoke Premium access.

### Supabase and Stripe setup

Supabase and Stripe are optional for the public explorer. With those variables
missing, RiskRadar still starts normally and keeps postcode search, maps,
nearby suggestions, and public evidence available. Account sign-in, checkout,
saved places, and other member-only actions show a controlled setup state until
the membership environment is complete; the frontend does not attempt a broken
Supabase request.

Providing only a Supabase secret key is not enough. Apply all SQL migrations in
`supabase/migrations`, enable Email authentication, configure local and
production magic-link redirect URLs, and provide separate frontend publishable
and backend secret keys. Then configure the Stripe recurring Price, Payment
Link, webhook endpoint, webhook signing secret, and customer portal.

Use `.env.example` as the local template and run:

```powershell
npm run membership:check
```

See `supabase/README.md` and `backend/DEPLOYMENT.md` for the exact dashboard
steps and environment-variable contract.

- `GET /api/watchlist`
  Lists the signed-in member's watched postcodes.

- `POST /api/watchlist`
  Creates a watched postcode for the signed-in member.
  - Body:
    ```json
    { "label": "Home", "postcode": "SE10 8EP" }
    ```

- `PATCH /api/watchlist/:id`
  Renames a watched postcode owned by the signed-in member.
  - Body:
    ```json
    { "label": "Family" }
    ```

- `DELETE /api/watchlist/:id`
  Deletes a watched postcode owned by the signed-in member.

- `POST /api/route-guard`
  Builds a Route Guard scan from backend-only free routing sources, then samples route sections for elevated area and live risk. Route Guard is a PRO website feature with 100 route scans included per calendar month.
  - Body:
    ```json
    {
      "start": "SE10 8EP",
      "destination": "London Bridge",
      "travelMode": "transit",
      "entitlement": "pro",
      "routeScansUsed": 4
    }
    ```
  - Returns route points, distance and duration estimates, sampled risk scores, hotzone sections, overall risk level, monthly usage, a zero-Google request cost estimate, provider metadata, and the area-intelligence disclaimer.
  - `ROUTE_PROVIDER=free-osm` uses backend-only Nominatim/OSRM requests and does not require `GOOGLE_MAPS_API_KEY`.
  - `ROUTE_PROVIDER=mock` remains available for deterministic offline demos.
  - Routing failures return structured errors; `ROUTE_GUARD_FALLBACK_TO_MOCK` is no longer used. A failed replacement scan leaves the previous route visible and tracking paused.
  - Transit mode currently uses a walking-corridor estimate until a public transport routing provider is connected.
  - Keep future Google credentials on the backend only. Never add a Google key to an `EXPO_PUBLIC_*` variable or frontend file.

- `GET /api/subscription-status`
  Returns free-tier usage limits, RiskRadar PRO pricing, the support contact email, and the honest PRO value proposition. Query parameters:
  - `used`
  - `dateKey`
  - `entitlement`

- `POST /api/safety-sessions`
  Creates a Safety Session for a trip, holiday, date, work visit, or marketplace meetup.

  Body:
  ```json
  {
    "destination": "SW1A 1AA",
    "purpose": "marketplace",
    "meetingContact": "Facebook Marketplace seller",
    "trustedEmail": "friend@example.com",
    "expectedEndAt": "2026-08-02T11:30:00.000Z",
    "notes": "Meet outside a busy station."
  }
  ```

- `GET /api/safety-sessions`
  Lists recent Safety Sessions from the current backend store. Query parameter:
  - `limit`

- `POST /api/safety-sessions/check-in`
  Marks a Safety Session as checked in and cancels its pending alert state.

  Body:
  ```json
  { "id": "session_..." }
  ```

- `GET /api/safety-session-share`
  Returns the public trusted-contact share view for a Safety Session. The response intentionally excludes `trustedEmail`. Query parameter:
  - `token`

Safety Sessions v1 store the plan, trusted-contact email, share token, status, and missed-check-in alert state. They do not contact emergency services, verify venues, provide continuous live tracking, or send SMS/push notifications in this version. Configure `SAFETY_SESSIONS_ENABLED=false` to disable the routes, `SAFETY_SESSIONS_FILE` to change the JSON state file, and `SAFETY_SESSION_MAX_ENTRIES` to tune retention.

- `POST /api/analyze-postcode`
  - Body:
    ```json
    { "postcode": "BR1 5NN" }
    ```
- `POST /api/analyze-point`
  - Body:
    ```json
    { "lat": 51.431075, "lng": 0.009835, "monthCount": 6 }
    ```
- `POST /api/analyze-area`
  - Body:
    ```json
    {
      "label": "Lewisham Patch",
      "points": [
        { "lat": 51.4280, "lng": 0.0035 },
        { "lat": 51.4365, "lng": 0.0035 },
        { "lat": 51.4365, "lng": 0.0175 },
        { "lat": 51.4280, "lng": 0.0175 }
      ],
      "monthCount": 6,
      "minimumClusterSize": 3,
      "maxClusters": 4
    }
    ```
- `POST /api/compare-postcodes`
  - Body:
    ```json
    { "postcodes": ["BR1 5NN", "SW1A 1AA"] }
    ```
- `POST /api/postcode-intelligence`
  - Body:
    ```json
    {
      "postcode": "BR1 5NN",
      "month": "2026-05",
      "radiusMeters": 900,
      "minimumClusterSize": 2,
      "maxClusters": 4
    }
    ```
  - Returns a bundled postcode-map payload with postcode analysis, postcode-radius crimes, exact-location crimes, hotspot clusters, and nearby postcode suggestions.
- `POST /api/map-intelligence`
  - Body:
    ```json
    {
      "mode": "postcode",
      "postcode": "BR1 5NN",
      "month": "2026-05",
      "radiusMeters": 900,
      "minimumClusterSize": 2,
      "maxClusters": 4
    }
    ```
  - Use `"mode": "point"` with `lat`/`lng`, or `"mode": "area"` with polygon `points`, to access the same bundled intelligence contract for all three explorer modes from one endpoint.
- `POST /api/map-feed`
  - Body:
    ```json
    {
      "mode": "postcode",
      "postcode": "BR1 5NN",
      "month": "2026-05",
      "radiusMeters": 900
    }
    ```
  - Use `"mode": "point"` with `lat`/`lng`, or `"mode": "area"` with polygon `points`, to access the same raw crime-feed contract for all three explorer modes from one endpoint.
- `POST /api/map-compare`
  - Body:
    ```json
    {
      "mode": "postcode",
      "postcodes": ["BR1 5NN", "SW1A 1AA"]
    }
    ```
  - Use `"mode": "point"` with a `points` array, or `"mode": "area"` with an `areas` array, to access the same comparison contract for all three explorer modes from one endpoint.
- Unified explorer endpoints are cached through the persistent analysis cache when `ANALYSIS_CACHE_ENABLED` is enabled, which helps repeated public map requests return faster.
- `/health` now exposes `analysisCache.stats` so you can see hit/miss activity for `analysis`, `map-feed`, `map-intelligence`, and `map-compare`.
- `POST /api/compare-points`
  - Body:
    ```json
    {
      "points": [
        { "lat": 51.431075, "lng": 0.009835, "label": "Anchor point" },
        { "lat": 51.434075, "lng": 0.012835, "label": "Nearby point" }
      ]
    }
    ```
- `POST /api/postcode-crimes`
  - Body:
    ```json
    { "postcode": "BR1 5NN", "radiusMeters": 400, "month": "2026-05", "categories": ["violent-crime"] }
    ```
- `POST /api/point-crimes`
  - Body:
    ```json
    { "lat": 51.431075, "lng": 0.009835, "radiusMeters": 500, "month": "2026-05", "categories": ["violent-crime", "robbery"] }
    ```
- `POST /api/location-crimes`
  - Body:
    ```json
    { "lat": 51.431075, "lng": 0.009835, "month": "2026-05", "categories": ["violent-crime", "robbery"] }
    ```
  - Returns crimes at the nearest mapped street location rather than a radius around the point.
- `POST /api/point-intelligence`
  - Body:
    ```json
    {
      "lat": 51.431075,
      "lng": 0.009835,
      "month": "2026-05",
      "monthCount": 6,
      "radiusMeters": 900,
      "minimumClusterSize": 2,
      "maxClusters": 4
    }
    ```
  - Returns a bundled clickable-map payload with point analysis, exact-location crimes, hotspot clusters, neighbourhood boundary, and nearby postcode suggestions in one request.
- `POST /api/area-crimes`
  - Body:
    ```json
    {
      "points": [
        { "lat": 51.5007, "lng": -0.1246 },
        { "lat": 51.5035, "lng": -0.1246 },
        { "lat": 51.5035, "lng": -0.118 },
        { "lat": 51.5007, "lng": -0.118 }
      ],
      "month": "2026-05",
      "categories": ["robbery", "violent-crime"]
    }
    ```
- `POST /api/area-intelligence`
  - Body:
    ```json
    {
      "label": "Town centre patch",
      "points": [
        { "lat": 51.5007, "lng": -0.1246 },
        { "lat": 51.5035, "lng": -0.1246 },
        { "lat": 51.5035, "lng": -0.118 },
        { "lat": 51.5007, "lng": -0.118 }
      ],
      "monthCount": 6,
      "minimumClusterSize": 2,
      "maxClusters": 4
    }
    ```
  - Returns a bundled area-map payload with polygon analysis, filtered area crimes, hotspot clusters, center point, and nearby postcode suggestions.
- `POST /api/map-hotspots`
  - Body:
    ```json
    { "postcode": "BR1 5NN", "radiusMeters": 900, "month": "2026-05", "categories": ["violent-crime", "robbery"], "minimumClusterSize": 3, "maxClusters": 6 }
    ```
  - Or with an area polygon:
    ```json
    {
      "points": [
        { "lat": 51.4280, "lng": 0.0035 },
        { "lat": 51.4365, "lng": 0.0035 },
        { "lat": 51.4365, "lng": 0.0175 },
        { "lat": 51.4280, "lng": 0.0175 }
      ],
      "month": "2026-05",
      "minimumClusterSize": 3
    }
    ```
- `POST /api/monthly-crime-series`
  - Body:
    ```json
    { "postcode": "BR1 5NN", "radiusMeters": 400, "monthCount": 6, "categories": ["violent-crime", "robbery"] }
    ```
  - Or with an area polygon:
    ```json
    {
      "points": [
        { "lat": 51.4280, "lng": 0.0035 },
        { "lat": 51.4365, "lng": 0.0035 },
        { "lat": 51.4365, "lng": 0.0175 },
        { "lat": 51.4280, "lng": 0.0175 }
      ],
      "monthCount": 6,
      "categories": ["violent-crime", "robbery"]
    }
    ```
- `POST /api/compare-areas`
  - Body:
    ```json
    {
      "areas": [
        {
          "label": "Lewisham Patch A",
          "points": [
            { "lat": 51.4280, "lng": 0.0035 },
            { "lat": 51.4365, "lng": 0.0035 },
            { "lat": 51.4365, "lng": 0.0175 },
            { "lat": 51.4280, "lng": 0.0175 }
          ],
          "monthCount": 6,
          "categories": ["violent-crime", "robbery"]
        },
        {
          "label": "Lewisham Patch B",
          "points": [
            { "lat": 51.4235, "lng": 0.0060 },
            { "lat": 51.4310, "lng": 0.0060 },
            { "lat": 51.4310, "lng": 0.0185 },
            { "lat": 51.4235, "lng": 0.0185 }
          ],
          "monthCount": 6
        }
      ]
    }
    ```
- `GET /api/point-boundary?lat=51.431075&lng=0.009835`
- `GET /api/filter-metadata`
- `GET /api/recent-analyses?type=postcode&limit=10`
- `GET /api/analysis-snapshot?id=<snapshotId>`
- `DELETE /api/analysis-snapshot?id=<snapshotId>`
- `GET /api/search-presets?type=postcode&limit=20`
- `POST /api/search-presets`
  - Body:
    ```json
    { "type": "postcode", "label": "Home", "payload": { "postcode": "BR1 5NN" } }
    ```
- `GET /api/search-preset?id=<presetId>`
- `DELETE /api/search-preset?id=<presetId>`
- `POST /api/run-search-preset`
  - Body:
    ```json
    { "id": "<presetId>", "mode": "analyze" }
    ```
  - Or:
    ```json
    { "id": "<presetId>", "mode": "feed" }
    ```
  - `analyze` now works for saved `postcode`, `point`, and `area` presets.
- `GET /api/location-suggestions?lat=51.4062&lng=0.0186`
- `GET /api/admin/state-export`
- `POST /api/admin/state-import`
- `POST /api/admin/state-clear`
- `GET /health`

## Deployment notes

The backend is designed to be hosted separately from the Expo app and currently:

- caches upstream police and postcode lookups in memory
- dedupes identical live upstream GET requests so repeated searches do not hammer the public APIs
- retries throttled or flaky upstream calls with small backoff before failing
- falls back to a recent cached upstream response when a live upstream request times out or gets throttled
- applies simple per-client rate limiting for safer public deployment
- filters crimes to a postcode-focused radius around the searched coordinates
- keeps compare requests sequential to reduce public API rate-limit pressure
- exposes raw postcode crime feeds and polygon area crime feeds for future explorer/map features
- exposes clustered hotspot map data for postcode- or polygon-based map views
- exposes reusable monthly crime series data for postcode or area trend graphs
- exposes area comparison output with score, trend, and hotspot comparison data
- exposes arbitrary click-point crime feeds and neighbourhood boundary data for map tap workflows
- exposes current month/category filter metadata for explorer controls
- persists generated postcode and area analyses so they can be listed or reopened later
- lets saved analysis snapshots be removed cleanly through the backend API
- persists reusable saved search presets for postcode, point, or area targets
- allows saved presets to be executed directly through the backend
- exposes request, route, cache, retry, and rate-limit metrics through `/health`
- supports protected state export, import, and targeted clearing for safer production operations

For backend env vars and cache settings, see [backend/DEPLOYMENT.md](C:/Users/china/.gemini/antigravity/scratch/riskradar-expo/backend/DEPLOYMENT.md).

## Production recommendation

For a public deployment:

1. Deploy the included Docker image on Render, Railway, Fly.io, a VPS, or similar. It hosts the web app and API together.
2. Set `EXPO_PUBLIC_API_BASE_URL` only if you intentionally host the Expo frontend on another domain.
3. Set `CORS_ALLOW_ORIGIN` to your production app origin instead of `*` once the final host is known.
4. Tune `RATE_LIMIT_MAX_REQUESTS` and cache env vars for your traffic profile.
5. Replace in-memory cache with a persistent/shared cache or stored crime snapshots as traffic grows.
6. Build native releases from Expo once the backend URL is stable; the Docker image already builds the web release.
