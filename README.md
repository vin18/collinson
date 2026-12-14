# Seven-day activity ranking service

**Status: Phases 1–6 implemented and tested.** GraphQL now exposes the existing city/country → Open-Meteo → SQLite cache → ranking service. Both the local server and CLI are available.

The planned backend accepts a city/town and country, then ranks skiing, surfing, outdoor sightseeing, and indoor sightseeing for each of seven dates, including today in the destination timezone. Weather must be persisted. Applicability is scoped to the city/town; coordinates supplied by clients, reverse geocoding, and travel-radius searches are outside v1.

## Setup and verification

Runtime: Node.js **25.8.2** (pinned to the locally verified version), npm **11.11.1**. This increment uses JavaScript ES modules, JSDoc, and Node's built-in test runner. The only third-party dependency is pinned GraphQL.js **16.15.0**. There is no compilation step. TypeScript was proposed earlier but is not installed for this minimal increment.

```sh
cd /Users/vinitraut/dev/collinson
nvm use # if you use nvm; otherwise select Node 25.8.2 yourself
npm ci
npm test
npm run check
```

`npm test` runs deterministic tests with fake HTTP responses and in-memory/temporary SQLite databases; no external database server, network, or API keys are required. `npm run check` recursively checks JavaScript syntax; it is not a TypeScript type check. SQLite uses the pinned Node runtime's built-in `node:sqlite` module. Automated HTTP tests bind ephemeral loopback ports and never call external APIs.

## Start the GraphQL server

```sh
npm start
```

The server listens at `http://127.0.0.1:4000/graphql` and uses `./data/rankings.sqlite`. Set `PORT` and/or `DB_PATH` to override those defaults. It is a local JSON API with no frontend, GraphiQL, or authentication layer. Ctrl-C/SIGTERM stops accepting requests, drains normal active requests, and closes SQLite. A 15-second shutdown deadline forcibly closes stuck HTTP connections; completed requests close their keep-alive connection during shutdown. In-flight provider operations retain their existing five-second deadlines.

Send a query:

```sh
curl -sS http://127.0.0.1:4000/graphql \
  -H 'Content-Type: application/json' \
  --data-binary '{"query":"query Rankings($input: LocationInput!) { activityRankings(input: $input) { status candidates { id name countryCode region } location { name timeZone } sources { weather { status fetchedAt expiresAt } marine { status code } } ranking { evaluatedAt scoringVersion days { date activities { activity status score rating } } } } }","variables":{"input":{"city":"Mumbai","countryCode":"IN"}}}'
```

The schema is in `src/graphql/schema.graphql`. The single query is:

```graphql
activityRankings(input: LocationInput!): ActivityRankingResult
```

The response has `status: OK | PARTIAL | NOT_FOUND | AMBIGUOUS`. Successful/partial results include `location`, `sources`, and `ranking`; not-found/ambiguous results have null ranking/location/sources and an empty/populated candidate list. `candidates` is always an array. Unknown applicability remains null-scored in the default server, just as in the CLI; weather alone does not establish activity availability.

GraphQL supports variables, operation names, aliases, fragments, and selected fields through GraphQL.js. The public schema has typed activity/status/rating enums and nullable scores/metrics. Source fetch/expiry timestamps are **UTC ISO-8601 strings** at this boundary (the internal service and CLI still use epoch milliseconds). No custom timestamp scalar or change to the stored representation is needed.

### GraphQL errors and HTTP behavior

- `POST /graphql` accepts a single JSON request object with `query`, optional `variables`, and optional `operationName`.
- Syntax/schema/variable-coercion/envelope failures return HTTP 400 with `errors[].extensions.code` (`GRAPHQL_PARSE_FAILED`, `GRAPHQL_VALIDATION_FAILED`, `BAD_USER_INPUT`, or `BAD_REQUEST`). No resolver/provider I/O is performed for these request failures.
- Once execution begins, resolver errors return HTTP 200 with `data.activityRankings: null` and an error code: `BAD_USER_INPUT`, `UPSTREAM_UNAVAILABLE`, `UPSTREAM_INVALID_RESPONSE`, `STORAGE_ERROR`, or `INTERNAL_SERVER_ERROR`. Domain input errors retain field-level `issues`.
- Operational errors use fixed public messages; unexpected errors do not expose stack traces, SQL, provider messages, or causes.
- Location not-found/ambiguity and partial forecasts are normal typed data outcomes, not GraphQL exceptions.
- Unsupported methods return 405; other paths 404; non-JSON content 415; bodies exceeding 64 KiB (including chunked uploads) return 413; incomplete bodies exceeding ten seconds return 408. Oversized/timed-out connections are closed. Client disconnects do not break subsequent requests. Parsing is capped at 10,000 GraphQL tokens. Mutation/subscription operations, batched request arrays, GET queries, and UI routes are not supported.
- Responses use `application/json` and `Cache-Control: no-store`. This prevents HTTP response reuse while preserving the existing one-hour database forecast cache.

This is a minimal local JSON transport, not a claim of full GraphQL-over-HTTP content negotiation or production query-cost controls. Scoring rules and the database-swapping boundary remain unchanged; Phase 6 hardens error paths without changing the one-hour TTL or no-expired-fallback policy.

## Implemented input contract

```json
{ "city": "Mumbai", "countryCode": "IN" }
```

- Both fields are required strings. Extra fields are rejected.
- City names are Unicode-normalized (NFC), trimmed, and consecutive whitespace is collapsed. The normalized name must contain 1–100 Unicode code points. Accents and non-Latin names are preserved.
- `countryCode` must contain exactly two ASCII letters after trimming; it is normalized to uppercase. Country names such as `India` are not accepted.
- This checks country-code syntax only. It does not claim that every two-letter value is an assigned country code or that a supplied city exists. The Open-Meteo adapter resolves the supplied country/city pair and validates returned location metadata; it never accepts candidates from another country. No separate ISO-country catalog is bundled.
- Invalid input returns `BAD_USER_INPUT` with field-specific issues; it does not throw for ordinary invalid JSON inputs.

The exported functions are in `src/location-contract.js`:

```js
import { validateLocationInput, classifyLocationMatches } from './src/location-contract.js';

validateLocationInput({ city: ' Mumbai ', countryCode: 'in' });
// { ok: true, value: { city: 'Mumbai', countryCode: 'IN' } }

validateLocationInput({ city: 'Mumbai' });
// { ok: false, error: { code: 'BAD_USER_INPUT', issues: [...] } }

classifyLocationMatches([]);
// { status: 'NOT_FOUND', candidates: [] }
```

`classifyLocationMatches` is a pure contract helper for an already validated, deduplicated candidate list filtered to the requested country. One candidate yields `RESOLVED`; multiple candidates yield `AMBIGUOUS` with all candidates. It never silently selects the first. The Open-Meteo adapter now retrieves, validates, country-filters, and deduplicates candidates before classification. Same-name cities within one country remain an explicit ambiguity; additional disambiguation input is deferred.

## Ranking engine

`src/ranking.js` exports `buildRankings({ timeZone, hourly, applicability, now })`. It returns seven chronological destination-local dates, including today, each containing all four activity entries. It also returns evaluation time, scoring version (`simple-v1`), the activity window, aggregated metrics, and rule-based reasons.

The full **09:00–18:00** local window is used even when the request arrives after 18:00. Scored activities sort by score descending, then alphabetically by activity ID. Unscored entries follow, also alphabetically. There is no overall weekly winner.

### Approved scoring rules

Good = **3**, Okay = **2**, Poor = **1**. For outdoor activities, any Poor component means Poor; otherwise all Good components mean Good; otherwise Okay. These are exercise assumptions, not validated sporting or safety recommendations.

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

### Applicability and data status

Pass explicit applicability per activity: `APPLICABLE`, `NOT_APPLICABLE`, or `UNKNOWN`. Omitted or unrecognized evidence defaults to unknown. Phase 2 consumes evidence; it does not infer it from weather or maintain a geographic dataset.

- `NOT_APPLICABLE`: known impossible under the selected activity definition; null score/rating.
- `UNKNOWN_APPLICABILITY`: insufficient location evidence; null score/rating.
- `DATA_UNAVAILABLE`: applicable but required weather is missing/invalid; null score/rating.
- `SCORED`: applicable and all required metrics are available; Good/Okay/Poor score and reasons.

Applicability takes precedence over data availability. Zero snow is a valid Poor condition, not missing data. Missing snow/wave values do not prevent unrelated activities from being scored.

### Normalized hourly input

Each row represents a destination-local hourly interval `[startTime, startTime + one hour)`. `startTime` is UTC epoch milliseconds. Fields are `temperatureC`, `precipitationMm` (total for that interval), `windKmh`, `snowDepthM`, and `waveHeightM` (significant wave height).

The window requires one row for every local starting hour **09 through 17**. All rows must be aligned to local whole hours and contiguous in real time. Missing or duplicate intervals leave the day's metrics unavailable; invalid individual measurements only affect their dependent metrics. Numeric values must be finite; non-temperature measurements must also be nonnegative. The adapter validates units, matching array lengths, strictly increasing timestamps, finite numbers, nonnegative physical quantities, and temperature above absolute zero before storage.

The adapter normalizes provider timestamp semantics and supplies interval precipitation correctly; the service joins land/marine samples by timestamp. Raw Open-Meteo responses are not accepted by the ranking engine. This is particularly important for preceding-hour accumulations and non-whole-hour timezone offsets. Unusual clock changes inside the window are treated as unavailable when complete, unique hourly coverage cannot be established.

Explicit destination timezone is required. Calendar dates are calculated independently of 24-hour UTC durations, so normal DST transitions and month/year boundaries do not shift the seven-day horizon. Invalid timezone, invalid evaluation date, or malformed internal timestamps raise a `RangeError` for the later application boundary to handle.

### Fixture example

```js
import { buildRankings } from './src/ranking.js';

const hourly = Array.from({ length: 9 }, (_, hour) => ({
  startTime: Date.parse('2026-12-13T09:00:00Z') + hour * 3_600_000,
  temperatureC: 20,
  precipitationMm: 0,
  windKmh: 10,
  snowDepthM: null,
  waveHeightM: null,
}));

const result = buildRankings({
  timeZone: 'UTC',
  hourly,
  // Explicit fixture evidence, not a claim about a real city's venues.
  applicability: {
    OUTDOOR_SIGHTSEEING: 'APPLICABLE',
    INDOOR_SIGHTSEEING: 'APPLICABLE',
  },
  now: () => new Date('2026-12-13T23:00:00Z'),
});

console.log(result.days[0].activities.map(({ activity, score, status }) => ({ activity, score, status })));
// OUTDOOR_SIGHTSEEING: 3, SCORED
// INDOOR_SIGHTSEEING: 2, SCORED
// SKIING: null, UNKNOWN_APPLICABILITY
// SURFING: null, UNKNOWN_APPLICABILITY
```

This example intentionally supplies only today's weather; the six future dates stay present with unavailable scores for applicable activities. No missing forecast is invented or copied forward.

## Run against Open-Meteo

```sh
npm run rank -- --city Mumbai --countryCode IN
```

This makes live requests on a cold cache and writes `./data/rankings.sqlite`. Use `--db /absolute/path/forecast.sqlite` to choose a different file. The CLI creates the parent directory and closes the connection before exiting. Repeat the command to reuse persistent data. Output is JSON; input/upstream/storage failures use a nonzero exit code. `NOT_FOUND` and `AMBIGUOUS` are explicit location outcomes without forecast calls.

**Applicability remains conservative:** no geographic evidence dataset is installed, so the default CLI returns `UNKNOWN_APPLICABILITY` for all activities, even when weather is available. `status: OK` means data retrieval and processing succeeded, not that activities are confirmed possible. The application accepts an injected `applicabilityFor(location)` function; tests supply explicit evidence to verify actual scores. Do not infer skiing/surfing availability from weather or marine-grid presence.

## Open-Meteo integration

- Geocoding uses city text plus `countryCode`, requests up to 100 candidates, validates metadata/timezone, keeps populated-place results, and deduplicates by canonical ID. Matching follows provider search semantics; multiple matches are not silently resolved.
- Weather requests `temperature_2m`, `precipitation`, `wind_speed_10m`, and `snow_depth` in explicit metric units.
- Marine requests `wave_height`. Its grid coordinates are returned separately from the town coordinates; they do not establish beach access.
- Both forecasts request explicit start/end dates, destination timezone, and Unix timestamps. Normalization keeps hourly values aligned to the destination; preceding-hour precipitation at t+1h is assigned to the interval beginning at t. Gaps remain gaps.
- Malformed units, arrays, timestamps, or measurements are rejected before persistence. Explicit nulls and truncated but structurally valid horizons are retained as known gaps, not replaced with zeros.
- Each HTTP request has a five-second deadline covering fetch and JSON-body parsing. Land/marine calls run concurrently. No automatic retry loop; later requests may retry after backoff.

## Persistence and cache policy

SQLite is both the durable store and the forecast cache; there is no Redis layer, background scheduler, or ranking-response cache.

| Data | Lifetime / policy |
| --- | --- |
| Successful or ambiguous location lookup | Seven days |
| Confirmed location not found | Ten minutes |
| Weather and marine snapshots | One hour each, measured from successful fetch completion |
| Derived rankings | Recomputed per request, never persisted |
| Failed provider request | Thirty-second in-process backoff, extended by Retry-After when supplied |

At exactly `expiresAt`, data is expired. Expired data is **never returned as fallback**. Internal/CLI source fetch/expiry timestamps use UTC epoch milliseconds; GraphQL exposes ISO strings. Fetch time means retrieval time, not model initialization time; one-hour reuse is a bounded-fetch-age promise, not guaranteed access to the newest model run.

Snapshots are invalidated by expiry, a newly requested date outside their attempted horizon, changed coordinates/timezone, or a changed provider/configuration version. A scoring-only change does not invalidate weather. The service uses normalized city/country keys for lookup caching and canonical location IDs for forecasts.

Midnight recalculates the seven local dates and refreshes if the new last date was not requested previously. A successful recent response with null measurements or incomplete coverage is retained until expiry: gaps do not trigger an endless fetch loop. No fabricated forecast fills the gap.

One in-flight promise per lookup or forecast key coalesces concurrent requests within one service instance. Forecast keys include location/source/configuration/date range. Failed requests do not become negative location results. Concurrency coalescing and backoff reset on process restart; persisted successful data survives.

### Swappable repository

`src/ranking-service.js` only uses the asynchronous contract documented in `src/repositories/contract.js`:

- `getSearch(key)` / `putSearch(search)`
- `getForecast(locationId, source)` / `putForecast(snapshot)`
- `close()` for lifecycle management

Methods return plain objects or null and reject on failure. SQLite-specific SQL exists only in `src/repositories/sqlite.js`. A PostgreSQL adapter would implement these methods and run the same contract/service tests; it would replace only the composition wiring. PostgreSQL itself is not implemented.

SQLite stores canonical locations, search-to-candidate mappings, and the latest normalized JSON snapshot for each location/source. Search/location updates are transactional; snapshot replacement is atomic. Bad responses never overwrite the prior snapshot, even though that prior data cannot be served after expiry. Schema version 1 is initialized automatically; newer unknown schemas fail explicitly. SQLite uses WAL and a one-second busy timeout; its synchronous operations remain local to the adapter behind async methods.

Latest-only snapshots avoid forecast history growth, but inactive locations/search records are not automatically pruned in this take-home. Multiple processes/distributed request coalescing and production retention policy are outside this increment.

### Failure behavior

- Unusable/expired land data with failed refresh: controlled `UPSTREAM_UNAVAILABLE`; marine alone cannot supply the wind inputs required by our ratings.
- Marine unavailable with fresh land: `PARTIAL`, with surfing unscored according to applicability/data status.
- Some missing dates/metrics: retain seven dates and return `PARTIAL` independently of applicability. Unknown applicability stays unknown, but cannot hide incomplete weather behind `OK`. A response with no usable weather assessment is an upstream error, even if structurally valid.
- Repository read/write failure: `STORAGE_ERROR`, including when an upstream fetch succeeded. No unpersisted fallback.
- Invalid request: `BAD_USER_INPUT` before provider/storage access.

```js
import { createRankingService } from './src/ranking-service.js';
import { createOpenMeteoClient } from './src/adapters/open-meteo.js';
import { SqliteRepository } from './src/repositories/sqlite.js';

const repository = new SqliteRepository('./rankings.sqlite');
try {
  const service = createRankingService({ repository, client: createOpenMeteoClient() });
  const result = await service.rank({ city: 'Mumbai', countryCode: 'IN' });
  console.log(result);
} finally {
  await repository.close();
}
```

## Operational handling

- Applicability resolution happens before forecast retrieval/freshness checks, preventing asynchronous evidence lookup from making an otherwise-fresh response expire before scoring.
- Unread upstream HTTP error bodies are cancelled to release connections. Invalid region metadata is rejected before persistence, not deferred to GraphQL serialization.
- SQLite reads validate stored snapshot structure as well as JSON syntax; corrupt records return `STORAGE_ERROR`. The service does not silently bypass damaged storage or serve expired data.
- The server emits concise JSON request logs with HTTP status, duration, and public error codes. It never logs query text, variables, city input, provider messages, SQL, or stack traces. Shutdown logs state whether forced connection closure was needed.
- Provider deadlines, backoff, partial-result semantics, and explicit storage failures remain active through GraphQL. No retry loop, new stale-data allowance, or change to applicability inference was introduced.

## Verification

**99 tests pass:** 82 earlier cases plus 17 Phase 6 regression/lifecycle cases. Coverage now includes expiry during asynchronous work, partial coverage under unknown applicability, simultaneous GraphQL outages/recovery, destination-local midnight/DST through the public API, malformed stored/provider data, chunked/stalled uploads, disconnect recovery, safe logs, graceful/forced connection shutdown, invalid startup configuration, occupied ports, and the real server process handling SIGTERM.

The initial Phase 6 run had nine failures among 13 new tests. Fixes resolved them; a graceful-shutdown test also exposed keep-alive connections delaying normal closure, which was corrected. Four further lifecycle/disconnect checks were added; their intentional socket-reset handling was corrected in the test harness. Final `npm test` and `npm run check` pass. Automated tests use fake providers and temporary databases/loopback sockets; no external weather calls are needed.

Earlier live checks verified Mumbai forecasts and SQLite reuse, including restarting the real GraphQL server with persisted source timestamps unchanged. Phase 6 uses deterministic fault injection and process tests instead of repeating live calls. See NOTES.md for phase-specific evidence.

## Remaining work

Phase 6 is ready for review. Phase 7 is the remaining reproducible-handoff/documentation review. See [NOTES.md](NOTES.md) for decisions, test evidence, and the incremental plan. No frontend, deployment, repository publication, or PostgreSQL adapter has been added.

## Sources

Weather data: [Open-Meteo Forecast API](https://open-meteo.com/en/docs). Waves: [Open-Meteo Marine API](https://open-meteo.com/en/docs/marine-weather-api). Location lookup: [Open-Meteo Geocoding API](https://open-meteo.com/en/docs/geocoding-api), based on GeoNames. Open-Meteo combines forecasts from national weather providers; provider/model acknowledgements are listed in the linked Weather and Marine documentation. No individual model is pinned in this version.

GraphQL implementation reference: [GraphQL.js v16 request pipeline](https://www.graphql-js.org/api-v16/graphql/).
