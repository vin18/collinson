# Seven-day activity ranking service

Node.js + GraphQL backend for skiing, surfing, outdoor sightseeing, and indoor sightseeing, using Open-Meteo and a persistent SQLite forecast cache. Returns seven destination-local dates, including today, with four activity entries per date. No frontend or build step.

Ratings describe **weather suitability**, not verified venue availability. Each activity includes a separate `applicability` field. The default is `UNKNOWN` because no geographic evidence dataset is installed; this does not prevent weather scoring. Explicit `NOT_APPLICABLE` evidence suppresses the recommendation. Missing required weather produces `DATA_UNAVAILABLE` and a null score.

## Run locally

From the cloned repository directory, use **Node 25.8.2** (`.nvmrc`) and **npm 11.11.1**:

```sh
nvm use # optional if the pinned Node version is already active
npm ci
npm test
npm run check
npm start
```

The server listens at `http://127.0.0.1:4000/graphql`. SQLite initializes automatically at `./data/rankings.sqlite`; override with `PORT` and `DB_PATH`. No API key or database server is needed. Dependency installation and live forecasts require internet access; tests use fake providers and temporary databases. `npm run check` checks JavaScript syntax, not types. GraphQL.js is the only third-party dependency; SQLite and the test runner are built into Node.

```sh
curl -sS http://127.0.0.1:4000/graphql \
  -H 'Content-Type: application/json' \
  --data-binary '{"query":"query Rankings($input: LocationInput!) { activityRankings(input: $input) { status candidates { id name countryCode region } location { name timeZone } sources { weather { status fetchedAt expiresAt } marine { status code } } ranking { evaluatedAt days { date metrics { meanTemperatureC totalPrecipitationMm maxWindKmh minSnowDepthM maxWaveHeightM } activities { activity applicability status score rating } } } } }","variables":{"input":{"city":"Mumbai","countryCode":"IN"}}}'
```

CLI alternative: `npm run rank -- --city Mumbai --countryCode IN` (optional `--db /absolute/path/forecast.sqlite`). Stop the server with Ctrl-C/SIGTERM; it drains requests and closes SQLite, with a 15-second connection shutdown deadline.

## Contract and assumptions

- Required input: city/town name and two-letter `countryCode`. Names are Unicode-normalized, trimmed, and whitespace-collapsed; country codes are uppercased. Extra fields are rejected. Country-code validation checks syntax, not ISO membership.
- Location scope is the town itself. No client coordinates, nearby venues, reverse geocoding, or travel radius. Multiple provider matches return `AMBIGUOUS` candidates; none return `NOT_FOUND`. No arbitrary first match or candidate-selection input.
- Use the full **09:00 inclusive–18:00 exclusive** destination-local window, even after 18:00 today. Nine complete hourly intervals are required. Missing measurements remain null; precipitation is aligned to the interval it measures.
- Good = 3, Okay = 2, Poor = 1. Any Poor component makes an outdoor activity Poor; all Good makes it Good; otherwise Okay. These thresholds are exercise assumptions, not sporting safety advice.
- Sort scored activities descending, then alphabetically by activity ID; unscored activities follow alphabetically. There is no overall weekly winner.

| Activity / metric | Good | Okay | Poor |
| --- | --- | --- | --- |
| Outdoor: mean temperature | 15–25°C | 5–<15°C or >25–35°C | <5°C or >35°C |
| Outdoor: total precipitation | 0–1 mm | >1–5 mm | >5 mm |
| Outdoor: maximum wind | <20 km/h | 20–<40 km/h | ≥40 km/h |
| Skiing: minimum snow depth | ≥0.30 m | 0.10–<0.30 m | <0.10 m |
| Skiing: mean temperature | −10–0°C | −20–<−10°C or >0–5°C | <−20°C or >5°C |
| Skiing: maximum wind | <20 km/h | 20–<40 km/h | ≥40 km/h |
| Surfing: maximum significant wave height | 0.5–2 m | 0.3–<0.5 m or >2–3 m | <0.3 m or >3 m |
| Surfing: maximum wind | <15 km/h | 15–<30 km/h | ≥30 km/h |

Indoor sightseeing is **Good when outdoor weather is Poor**, and **Okay otherwise**. It uses the outdoor weather calculation independently of outdoor applicability. Missing required outdoor weather also prevents an indoor score.

Applicability is independent of the weather rating: `APPLICABLE`, `NOT_APPLICABLE`, or `UNKNOWN`. The service accepts an injected `applicabilityFor(location)` provider for future evidence sources. Marine-grid coverage does not prove beach access, and snow does not prove a ski venue exists. These are weather-based suggestions, not confirmed bookings or venue recommendations. Scoring contract version: `simple-v2` (thresholds unchanged).

## Data flow and cache

`GraphQL → input/location resolution → SQLite lookup → Open-Meteo on miss/expiry → persist normalized forecasts → daily scoring`

| Data | Reuse policy |
| --- | --- |
| Successful/ambiguous geocoding | Seven days |
| Confirmed not-found lookup | Ten minutes |
| Weather and marine snapshots | One hour each from successful fetch completion |
| Rankings | Recomputed for every request |
| Failed provider request | 30-second in-process backoff, extended by Retry-After |

At exactly expiry, refresh is required: **no expired-data fallback**. Changed coordinates/timezone/provider configuration or a newly requested date also invalidate reuse. Midnight recalculates the horizon. Recent incomplete forecasts are cached until expiry to avoid repeated requests for known gaps. Scoring changes do not invalidate weather.

Concurrent identical fetches share one promise within a service instance. SQLite survives restart; in-memory backoff/coalescing does not. Source timestamps in GraphQL are UTC ISO strings. A one-hour fetch age does not guarantee the latest provider model run.

SQLite stores canonical locations, lookup mappings, and the latest normalized snapshot per location/source. The asynchronous [repository contract](src/repositories/contract.js) isolates storage from the service; a PostgreSQL implementation could replace SQLite through composition wiring. PostgreSQL, distributed coalescing, and automatic pruning of inactive locations are not implemented.

## Errors and edge cases

The [GraphQL schema](src/graphql/schema.graphql) defines the complete response. `OK` and `PARTIAL` include location, sources, and seven ranking dates. `NOT_FOUND` and `AMBIGUOUS` return candidates with no ranking.

- Missing marine data or some daily measurements yields `PARTIAL`; missing values are never zero-filled. No usable land-weather assessment yields `UPSTREAM_UNAVAILABLE`.
- Storage failures yield `STORAGE_ERROR`; there is no unpersisted fallback. Malformed provider data is rejected before storage. Provider requests have five-second deadlines and no automatic retry loop.
- Request parsing/validation/coercion failures return HTTP 400. Resolver failures return HTTP 200 with GraphQL errors, a stable `extensions.code`, and a null result. Internal stack traces, SQL, and provider messages are hidden.
- Only JSON `POST /graphql` queries are supported. Other paths/methods/media types return 404/405/415; bodies above 64 KiB return 413; stalled bodies exceed ten seconds and return 408. Parsing is limited to 10,000 tokens. No mutations, subscriptions, batching, GraphiQL, authentication, or production query-cost controls.
- JSON request logs contain status, duration, and error codes, not query text or variables. HTTP responses use `Cache-Control: no-store`; the SQLite forecast cache still applies.

## Verification and working record

A clean Git clone installed successfully with `npm ci`; syntax checks and all 99 tests passed before the final applicability change. After that change, **100 tests pass**, including GraphQL coverage for weather scores alongside unknown applicability and null scores for known-impossible activities.

Live checks verified seven dates for Mumbai and persistent weather/marine cache reuse across repeated requests and server restart. Automated tests cover thresholds, missing data, timezones/DST, TTL boundaries, concurrency, storage/upstream failures, GraphQL transport, and process lifecycle; they do not require external APIs.

[NOTES.md](NOTES.md) preserves the original PM questions, evolving assumptions, test-first evidence, and user prompts. Earlier entries intentionally describe decisions that were later revised. Git commits preserve the implementation phases. We omitted a geographic venue dataset, frontend, deployment, PostgreSQL adapter, distributed caching, and production authentication to keep the submission focused. Dependencies, runtime databases, local environment files, and logs are ignored by Git.

## Data attribution

Weather: [Open-Meteo Forecast API](https://open-meteo.com/en/docs). Waves: [Open-Meteo Marine API](https://open-meteo.com/en/docs/marine-weather-api). Locations: [Open-Meteo Geocoding API](https://open-meteo.com/en/docs/geocoding-api), based on GeoNames. Provider/model acknowledgements are listed in the linked forecast documentation; no individual model is pinned.
