# Working notes

Current status: TypeScript migration completed after submission preparation; all 100 regression tests pass against compiled output. The simple-v2 scoring contract, API, cache policy, and SQLite schema are unchanged. Session 12 records the migration; earlier entries retain historical paths and commands.

## Session 1 — 2026-12-10: specification review only

Status: proposed decisions for review. No application, dependencies, executable tests, or deployment yet. The workspace was empty apart from Git metadata.

User request: work incrementally; first review ambiguities, propose assumptions and a phased plan, describe success/error/edge flows, and prepare core test cases. Review before implementation. Keep the solution simple and extensible.

Source: `/Users/vinitraut/Downloads/Senior and Lead Engineer Test 1.pdf`, page 1 (page 2 is blank).

### What the document actually requires

- Backend accepting a city or town, ranking the next seven days for skiing, surfing, outdoor sightseeing, and indoor sightseeing.
- Node.js and GraphQL.
- Open-Meteo weather, persisted instead of fetched on every request. Storage/model/refresh are our choices.
- No frontend. Prefer a focused submission.
- Show the working process, assumptions, and decisions; short README with run instructions.
- The eventual submission is a public GitHub repository, and the author asks to be notified on completion.

The last two submission actions are document requirements, not authorization to publish this workspace or contact anyone now. The user's incremental review request governs this session. Seven days describes the forecast horizon, not a stated delivery deadline.

## Session 2 — user review and revised decisions

Project directory: `/Users/vinitraut/dev/collinson`. NOTES.md and README.md were moved here; the original Git metadata remains in the old directory.

- Use a day-first result: for each of seven dates, rank the four activities. This supersedes the initial activity-first proposal.
- Include today and use the destination timezone. Whole-day versus remaining-hours treatment is not yet agreed.
- Weather suitability matters even when an activity is possible; explicitly handle activities that are impossible at the location as well. Applicability evidence and exact status rules remain to be designed.
- Indoor sightseeing is an alternative when outdoor conditions are unpleasant.
- A ranking must be current at API request time. Discuss database storage, caching, TTL, invalidation, refresh, and outage behavior later. The earlier six-hour refresh, 24-hour stale fallback, and 30-day geocoding cache proposals are withdrawn, not accepted defaults.
- Request-time ranking freshness does not automatically mean an upstream call on every request. The spec still requires persisted weather; how to reconcile reuse with freshness is the next data-design discussion.

Changed this session: updated the question register, flow, acceptance cases, architecture caveats, and README to match these decisions. No implementation or executable tests; none run.

## Product questions and proposed assumptions

The reviewed decisions below take precedence. Other assumptions remain proposals, not requirements quoted from the PDF. IDs let us record later changes without losing the original decision. These cover the material ambiguities in the brief; no interpretation can enumerate every possible future product decision.

### Product and API behavior

| ID | Question for a PM | Pragmatic v1 assumption |
| --- | --- | --- |
| P01 | Rank seven dates within each activity, or four activities within each date? | Reviewed: return seven chronological dates, each containing the four activities ranked by suitability for that day. No overall weekly winner. |
| P02 | Does “next seven days” include today? | Reviewed: today through today + 6 in the destination timezone. Reviewed: use the full 09:00–18:00 destination-local window, including elapsed hours today. |
| P03 | Which timezone defines dates? | Destination IANA timezone, never server/client timezone. Freeze the request's evaluation time for consistent behavior around midnight. |
| P04 | What does “good” mean and for whom? | General recreational weather suitability, with one fixed, documented profile per activity. No personal skill, accessibility, budget, or preference inputs. |
| P05 | Should the service establish whether an activity is actually available? | Reviewed: weather suitability matters for possible activities, and activities impossible at the location must be explicitly handled. Proposed: separate location applicability from weather suitability; retain every activity with status/reason. Evidence and rules for applicability are still open; do not infer impossibility from missing weather. |
| P06 | Numeric score, labels, or ordinal rank? | Reviewed: Good = 3, Okay = 2, Poor = 1; unscored = null with explicit status. No weights or continuous 0–100 scale. The ordered array is the ranking; avoid redundant rank fields. |
| P07 | What happens on equal scores or when every day is poor? | Proposed: within each date, sort equal scores by a fixed activity-ID order. Keep dates chronological. Retain all activities even if every scored activity is poor; first place does not imply good conditions. |
| P08 | How should missing or unsupported rankings appear? | Keep all four activities on each of seven dates. Proposed: distinguish NOT_APPLICABLE (known impossible here), UNKNOWN_APPLICABILITY (insufficient location evidence), and DATA_UNAVAILABLE from assessed poor weather. Unscored entries have null score and reason and follow scored activities in stable ID order. Final status schema remains open. |
| P09 | Should the user see why a date scored well? | Return short rule-based reasons, supporting weather metrics, scoring version, timezone, and source freshness. No generated prose or AI dependency in the service. |
| P10 | Are users comparing cities, dates, or activities? | Reviewed: one destination and seven daily activity rankings. Scoring must support comparison across activities within a day, with shared suitability anchors; cross-city comparison is outside v1. |
| P11 | Are accounts, authorization, UI, localization, or public hosting required? | Local reviewer-run backend, no accounts or UI, English responses. Hosting and production controls are separate scope. |

### Location and domain meaning

| ID | Question for a PM | Pragmatic v1 assumption |
| --- | --- | --- |
| L01 | Which countries and settlements are supported? | Globally searchable cities/towns resolved through Open-Meteo geocoding, subject to source coverage. No hardcoded city whitelist. |
| L02 | What if several places share a name? | Require city/town and country. If multiple settlements still match within that country, return an explicit ambiguous-location result with candidate names/regions; never silently select one. Any additional disambiguation input is deferred, not part of the agreed two-field contract. |
| L03 | What if there is no match, a typo, or incomplete input? | Trim/collapse whitespace, validate a bounded nonempty string, and preserve Unicode. Return not-found or candidates; do not invent a match. Let provider search handle name matching. |
| L04 | Can users pass coordinates, postal codes, regions, or landmarks? | Reviewed: public input is city/town and country, both required. Client coordinates, reverse geocoding, travel radius, location-ID input, landmark search, and postal-code support are outside v1. Reviewed country representation: two-letter countryCode, normalized uppercase; Phase 1 validates syntax and Phase 3 will validate geography. |
| L05 | Do similarly named inputs share persisted data? | Key weather by resolved location ID and source/configuration, not raw text. Persist canonical coordinates and timezone. Search caching and invalidation are deferred. |
| L06 | Does “city” mean its center, surrounding area, or a travel radius? | Reviewed: applicability is scoped to the selected city/town itself, not surrounding destinations or a travel radius. Resolve representative coordinates internally for Open-Meteo and report forecast-grid limitations. No nearby-resort/beach search; a representative point is not a municipal-boundary dataset. |
| D01 | What form of skiing and what terrain/elevation? | Recreational snow skiing weather at the selected coordinates. No resort or slope model; city-center weather can differ sharply from mountain weather. |
| D02 | Is fresh snowfall sufficient for skiing? | No. Use modeled snow depth when available, temperature, and wind. Snowfall alone cannot establish a snow base. Missing snow depth makes skiing unscored; zero modeled snow is a scored poor condition. |
| D03 | Can grooming, artificial snow, lift status, avalanches, or closures alter ranking? | They are unknown and excluded. A score cannot establish skiability or safety. |
| D04 | Does surfing mean ocean, lake, river, or artificial-wave surfing? | Ocean wave surfing using Open-Meteo Marine data; no lake/river/artificial-wave support. Weather-only surfing without wave data is insufficient. |
| D05 | How should inland towns or distant marine cells behave? | Determine location applicability separately from marine weather quality. A missing or distant marine grid does not prove surfing impossible. The earlier 25 km rule is withdrawn pending review of geographic evidence, activity scope, and travel radius. Known impossible locations must receive an explicit non-applicable result; unknown locations must remain distinguishable. |
| D06 | Which wave size, period, wind direction, and skill level are good for surfing? | Fixed moderate recreational wave-height preference and a wind penalty. Beach orientation, tides, currents, water temperature, and swell direction are excluded from the initial heuristic. Larger waves are not always better. |
| D07 | What does outdoor sightseeing include? | General walking/sightseeing. Favor comfortable temperature, less rain, and lighter wind; exclude extreme sports, venue-specific conditions, pollen, and air quality. |
| D08 | Is indoor sightseeing always equally good? | Reviewed: treat it as relative appeal of an indoor alternative when outdoor conditions are unpleasant. Reviewed: indoor is Good when outdoor weather is Poor, otherwise Okay. Explicitly exclude venue quality, availability, and travel safety. |
| D09 | Can dangerous weather make indoor sightseeing a top recommendation? | Scores are preferences, not travel advice. Surface severe-weather reason flags where available; do not claim an indoor venue is reachable/safe. Confirm any future hard exclusion policy separately. |
| D10 | Should season, hemisphere, weekends, holidays, or opening hours affect results? | No calendar bonuses or seasonal shortcuts. Use actual forecast inputs; no attraction calendar. |
| D11 | Does a whole-day average hide a short bad period? | Use a fixed local 09:00–18:00 activity window, with mean temperature, total precipitation, maximum wind, minimum snow depth, and maximum significant wave height. No additional severe-weather rule is included in the approved simple-v1 thresholds. This is a simple daily summary, not an hourly itinerary. |

### Data, freshness, and failure behavior

| ID | Question for a PM | Pragmatic v1 assumption |
| --- | --- | --- |
| F01 | Which Open-Meteo products count as the allowed source? | Geocoding + Weather Forecast + Marine APIs. Use provider default model selection initially; no second weather vendor. |
| F02 | What units should clients receive? | Explicit canonical units: Celsius, km/h, millimeters of precipitation, meters of snow depth/waves. Validate provider units before normalization; never confuse snowfall centimeters with snow-depth meters. |
| F03 | How precise should the data look? | Keep source precision for calculations; final scores are ordinal integers 1, 2, or 3. Do not imply neighborhood, slope, or beach precision from grid forecasts. |
| F04 | What if providers disagree about dates or return different horizons? | Join by actual timestamps/local dates, never by array position across sources. Always return seven requested date slots; missing dates remain unscored for affected activities. |
| F05 | How should DST and unusual offsets be handled? | Request hourly Unix timestamps and convert with the destination IANA zone before grouping. Never assume every local day has 24 hours or use a fixed UTC offset for the whole range. |
| F06 | How often must weather refresh? | Reviewed/implemented: weather and marine each have a one-hour TTL from successful fetch completion. Recompute rankings per request. This bounds retrieval age, not upstream model age. |
| F07 | Is a network fetch allowed on the first request? | Cold request fetches, validates, persists, then ranks. Subsequent valid lookups/snapshots reuse SQLite. Each provider request is bounded to five seconds; land/marine fetch concurrently. |
| F08 | Can stale weather be returned during an outage? | Reviewed/implemented: no expired-data fallback. At exact expiry refresh is required; failure yields partial results or a controlled error. Stored expired snapshots may remain but are not served. |
| F09 | What if only marine data fails? | Return partial fresh land results when marine is unavailable. Expired marine data is not reused; source timestamps/statuses are tracked separately. Applicability takes precedence over missing weather. |
| F10 | What if required fields are null, hours are absent, or values are implausible? | Validate shape, units, finite numbers, timestamps, and physical bounds. Require complete activity-window inputs for each score. Missing values affect only dependent activities/dates. Do not impute zeros. |
| F11 | What if the entire provider response is malformed? | Reject that response and retain its prior valid snapshot. No partial destructive overwrite. Structurally valid responses with explicit missing measurements may be stored with coverage metadata. |
| F12 | What should users see when no usable weather exists? | A stable upstream-unavailable error, not fabricated scores. If at least one activity/date is usable, return partial results and per-source warnings. |
| F13 | What should happen on timeout, throttling, or provider errors? | Five-second provider deadline covering fetch/body, no immediate retry loop, thirty-second failure backoff extended by Retry-After. Errors are never cached as successful no-match lookups. |
| F14 | Can many simultaneous requests trigger repeated fetches? | Coalesce in-flight lookups/forecast fetches within one service instance; durable snapshots live in SQLite. In-memory backoff/coalescing reset after restart. Distributed locking is out of scope. |
| F15 | How long should locations and forecasts be retained? | Keep latest snapshot per location/source. Successful/ambiguous lookup TTL seven days; confirmed not-found TTL ten minutes. No automatic inactive-location pruning or forecast history. |
| F16 | Must rankings themselves be stored? | Persist normalized forecast inputs and source metadata, then derive scores on reads. Record scoring version in responses; changing rules does not require another weather fetch. |
| F17 | What if the database fails during read or write? | Return a controlled storage error; do not quietly switch to an unpersisted service. Atomic snapshot replacement retains old data when writes fail. |
| F18 | Do model confidence and longer-range uncertainty change scores? | Label results as forecast heuristics; no invented confidence percentage or automatic day-seven penalty. Scoring version and freshness make results explainable. |
| F19 | Are there throughput, uptime, or latency targets? | SQLite via a swappable async repository; one-process local service with bounded upstream waits and a one-second database busy timeout. No Redis, queue, or distributed cache. |
| F20 | What attribution and commercial usage assumptions apply? | Include Open-Meteo and underlying-source attribution in README/response metadata as applicable. Treat this as a local evaluation; verify terms before commercial deployment. |

## Decisions to settle first

Reviewed: daily activity rankings, full 09:00–18:00 destination-local window including today, unknown applicability where evidence is insufficient, and the simple Good/Okay/Poor thresholds documented in README. Reviewed and implemented: SQLite behind a repository boundary, one-hour forecast TTL, and no expired-data fallback. See Session 7 for lookup TTLs, invalidation, and failure behavior.

The user approved the simple threshold table before Phase 2 implementation. These thresholds are product assumptions, not meteorological facts; no weighted formula or extra safety override has been added.

## Minimal architecture proposal

Node.js and GraphQL are required. The implementation uses pinned Node 25.8.2, JavaScript, GraphQL.js 16.15.0, and built-in SQLite behind an async repository contract. GraphQL wiring is implemented; PostgreSQL remains a possible future repository implementation.

`GraphQL resolver -> ranking service -> location/weather adapters + persistence boundary -> applicability checks and pure scoring functions`

- GraphQL handles input and result/error contracts, not scoring math.
- Each activity has a small pure scorer with declared required inputs and a versioned rule table. Adding/removing a scorer should not require rewriting retrieval logic.
- Provider adapters validate and normalize external data. The application owns date/coverage/freshness policy.
- Persist normalized weather snapshots, source fetch/expiry timestamps, attempted dates, and source grid coordinates. SQLite serves as the persistent cache; policy is in the application service rather than the repository.
- Clock, provider client, and repository are replaceable for tests. Avoid a plugin framework or generic infrastructure layers.
- Reviewed public input: city/town and country, both required. Resolve canonical coordinates/timezone internally. Proposed single ranking query; return explicit not-found or ambiguous-location outcomes. No client coordinates, location-ID input, or radius parameter in v1. Country encoding is two-letter countryCode. The Phase 5 schema now exposes activityRankings(input: LocationInput!) with required city and countryCode.

## High-level flow

The flow below now reflects the approved SQLite/one-hour freshness policy.

```mermaid
flowchart TD
    A[GraphQL request and evaluation time] --> B{Valid city/town and country?}
    B -- No --> E[Input error]
    B -- Yes --> C[Resolve canonical location]
    C --> D{One selected location?}
    D -- None --> N[Location not found]
    D -- Multiple --> M[Return ambiguous-location result with candidates]
    D -- Yes --> T[Compute today through day six in destination timezone]
    T --> L[Determine activity applicability from agreed evidence]
    L --> R[Read SQLite; refresh expired or newly required dates; persist validated results]
    R -- Provider or storage failure --> X[Storage error or fresh partial result; no expired fallback]
    R --> S[Score assessable activities for each date]
    S --> H[Seven chronological dates with four activity entries each]
    H --> I[Sort scored activities; retain non-applicable and unknown entries with reasons]
    I --> O[Return rankings and source timestamps]
```

Edge cases to retain: ambiguous city within a country, unknown city/country pair, midnight/DST rollover, a known impossible activity, unknown applicability, unavailable marine data, incomplete forecast dates, malformed provider payload, and storage failure. These are separate conditions; do not use weather absence as geographic evidence. Persistence, reuse, invalidation, and outage rules are now documented in Session 7 and README.

## Phased plan and review gates

This is the current implementation plan, replacing the earlier coarse phase outline. Phases are reviewable increments, not calendar days. The seven-day requirement describes the forecast horizon.

Status: Phases 0–7 completed for the reviewed scope. Phase 7 evidence and remaining assignment-fit limitations are recorded in Session 10. Publication is pending a separate user instruction.

### Working agreement for every phase

1. Review only the decisions needed for that phase and record assumptions.
2. Write a small set of meaningful failing tests before the corresponding behavior.
3. Implement the minimum needed to pass, then refactor while keeping tests green.
4. Run relevant tests and the existing regression suite; run type/build checks once configured.
5. Update NOTES.md with changes, decisions, actual verification results, limitations, and next steps. Update README.md whenever setup or public behavior changes.
6. Stop for review before starting the next phase. A phase is complete only when its acceptance criteria pass; do not report unrun checks as passed.

Design-only work uses reviewed examples as its completion evidence. Do not write artificial tests for documentation or package setup.

### Phase 0 — Requirements review (completed)

- Read the exercise, separate required behavior from proposals, and record PM questions.
- Confirm day-first rankings, destination-local today, activity applicability handling, and indoor alternatives.
- Leave request-time freshness implementation and database/cache policies open.
- Deliverables: requirements register, initial flow, README, and this plan.
- Review evidence: the user's five clarifications are recorded in Session 2. Remaining product details are explicitly unresolved.

### Phase 1 — Agree the contract and establish the test setup

**Outcome:** a precise, small contract that can drive implementation.

- Decide how location applicability is established and how unknown evidence is represented. Resolved for this increment: return unknown when evidence is insufficient; do not add a geographic dataset or infer availability from weather.
- Agree a common score scale, initial scoring table for all four activities, tie ordering, null/status behavior, and reasons.
- Decide the activity window and how to treat today's elapsed hours, including a request after the window ends.
- Agree example request/response shapes and location ambiguity handling. Sketch the GraphQL contract without building a server yet.
- Select and pin Node.js, language choice, package manager, and a minimal test runner. Establish only the folders needed by the next phase.
- Establish Git tracking in the new project directory after inspecting the existing repository metadata; preserve any history. No publishing.
- Acceptance examples: one normal day, an impossible activity, unknown applicability, missing weather, tied scores, and a late-evening request.
- Exit: reviewed contract/examples and scoring table; reproducible local test command. Do not implement scorers here or add a dummy passing test to claim coverage.
- Deferred: database, TTL, caching, invalidation, retry/fallback policies, and hosting.

### Phase 2 — Pure ranking engine with fixture data

**Outcome:** produce seven daily activity rankings without network or database dependencies.

- Generate today through today + 6 using an injected clock and destination timezone.
- Aggregate normalized fixture inputs according to the reviewed activity window.
- Implement separate activity scorers and applicability handling; assemble seven chronological days containing all four activities.
- Keep scoring rules outside GraphQL/provider code, with a small shared input/output contract rather than a plugin framework.
- Tests first: seven-date window; cross-activity ordering; deterministic ties; threshold boundaries; impossible versus unknown versus missing data; indoor alternative; midnight/DST; reviewed treatment of elapsed hours.
- Exit: exact expected outputs for reviewed fixtures, passing domain tests, and no network/storage dependency in the engine.
- Review: inspect example rankings and their reasons before introducing real data.

### Phase 3 — Location resolution and Open-Meteo adapters

**Outcome:** turn external responses into the domain inputs the tested engine understands.

- Resolve required city/town and country input to internal canonical location IDs, coordinates, and timezone; handle no match and multiple matches within the country explicitly.
- Verify exact Weather Forecast and Marine fields, units, timestamps, geographic coverage, and seven-day availability against current documentation/sample responses.
- Implement small provider adapters and validate external payloads. Join land/marine data by timestamps, not array index.
- Implement the applicability evidence mechanism agreed in Phase 1, keeping absence of marine data separate from geographic impossibility.
- Use recorded/synthetic response fixtures in automated tests; any live smoke check is separate and non-deterministic.
- Tests first: unique/ambiguous/not-found location; Unicode input; unit normalization; nulls; malformed arrays; missing days; mismatched timestamps; marine failure; applicability evidence.
- Exit: adapters produce correct domain inputs or explicit errors from fixtures, and usable inputs flow into the Phase 2 engine.
- Deferred: public request wiring and reuse policy. Adapter tests may fetch through a fake client; this is not yet the finished persisted service.

### Phase 4 — Review and implement storage and request-time freshness

**Outcome:** persisted forecasts with a clearly agreed definition of freshness.

Start with a design checkpoint before writing this phase's implementation:

- Define what “fresh at request time” means: ranking evaluation time, upstream forecast age, source update cadence, and acceptable request latency.
- Choose database and schema, canonical keys, retention, and stored source/coverage metadata.
- Decide what can be reused, whether a separate cache is needed, TTL if appropriate, and invalidation on date rollover, missing coverage, or changed configuration.
- Decide whether rankings are derived per request or cached, and how scoring-version changes affect any cached result.
- Agree outage behavior: fail, partial results, or explicitly bounded stale fallback. No stale policy or TTL is assumed in advance.
- Agree concurrency, timeouts, retry/backoff, and source-specific freshness behavior only as needed for the single-process service.

Then implement the reviewed policy behind a small persistence boundary.

- Tests first: persist/reopen; canonical-key isolation; reusable versus refresh-required inputs; clock/date rollover; incomplete coverage; atomic replacement; storage failure; source-specific age; concurrent requests under the chosen policy.
- Exit: forecast data survives restart, requests satisfy the agreed freshness rules, and reuse avoids an upstream fetch on every request as required by the exercise. If those goals conflict under the proposed policy, resolve the conflict at the design checkpoint.
- Review: inspect a concrete cold-request, repeat-request, and refresh-required example with provider call counts and source timestamps.

### Phase 5 — GraphQL end-to-end service

**Outcome:** a runnable backend exposing the complete successful workflow.

- Implement the reviewed schema, input validation, resolver, and application service.
- Wire location resolution, applicability evidence, persisted forecast retrieval, and ranking.
- Return seven date groups, each with four activity entries, plus reasons, statuses, timezone, and agreed freshness metadata.
- Keep resolvers thin; keep GraphQL error mapping separate from domain scoring.
- Tests first: execute a real GraphQL query through real application components and a temporary database with fake upstream responses; validate successful results, invalid input, ambiguous city, unknown location, null score/status, and request-time evaluation.
- Exit: documented local start command and sample query work; schema-level integration tests and all earlier tests pass. A restart/repeat-query check demonstrates durable storage behavior.
- Review: inspect actual response examples before adding final failure-path coverage.

### Phase 6 — Failure paths and edge-case verification

**Outcome:** predictable behavior when inputs, dependencies, or time boundaries are unfavorable.

- Complete integrated coverage for the failure policies already agreed in Phase 4; do not invent new cache policy here.
- Exercise provider timeouts, throttling, malformed data, one-source failure, total outage, database failure, incomplete seven-day coverage, and simultaneous requests.
- Verify midnight/DST and activity-window behavior through the public API, not only isolated domain functions.
- Add concise operational logs without exposing internal errors in public responses; verify clean startup/shutdown and bounded network waits.
- Tests first: focused regression tests for uncovered failure paths. Reuse lower-level tests; avoid duplicating every unit test at the API layer.
- Exit: each agreed success/error/edge scenario has passing evidence; no fabricated scores, silent geographic assumptions, or silently stale responses.
- Review: summarize remaining limitations and any consciously omitted production features.

### Phase 7 — Reproducible handoff and final documentation

**Outcome:** a focused submission another engineer can run and understand.

- Verify clean installation, database initialization, start, query, and test commands from the README.
- Finish examples, assumptions, scoring explanation, source attribution, and known limitations.
- Retain the factual phase-by-phase decision record and user-visible session prompts in NOTES.md.
- Run the complete test suite and build/type checks; perform a small live API smoke check if available and record its actual outcome separately.
- Inspect repository contents for generated data, local configuration, and unnecessary files; document what is intentionally excluded.
- Exit: reproducible instructions, passing automated verification, an honest live-check result, and a concise final change summary.
- Public GitHub publishing or notifying the exercise author remains a separate user-directed action.

### Phase summary format

For each completed phase, append: status; behavior/files changed; decisions made or revised; test commands and actual results; known limitations; next phase and its open decisions. Keep README accurate throughout rather than waiting until Phase 7.

## Core tests to write first (acceptance specifications)

This is the cross-phase acceptance map. Phase 2 has implemented and verified the domain/date cases T01–T04 with fixtures; T07 has Phase 1 contract-only coverage, not live resolution. Persistence, provider failure, concurrency, and GraphQL cases remain for their later phases. See Session 6 for actual executed results.

| Test | Given / When | Required assertion |
| --- | --- | --- |
| T01 — rank and tie behavior | Seven fixed daily feature sets; two activities tie on one date | Seven unique dates in chronological order; each contains all four activities, scored best first with stable activity-ID ties; all-Poor scores remain valid; missing data is null rather than zero. |
| T02 — domain behavior | Mild/dry/calm vs wet/windy outdoor fixtures; sufficient vs zero snow; moderate vs excessive waves | Outdoor comfort improves under the first fixture; indoor alternative preference rises with outdoor discomfort; zero snow does not get a good skiing score; excessive waves do not win merely by being larger. Expected exact scores come from the reviewed rule table. |
| T03 — absent data is not zero | Snow depth is null on one date and zero on another; marine data missing | Null depth yields null skiing score with reason; zero depth yields a real low score; surfing is unscored; unaffected sightseeing scores remain present. |
| T04 — local dates and DST | Inject clock near UTC/local midnight and a fixture crossing a DST transition | Dates are today through +6 at destination; each hourly point is assigned by IANA-local date/time; no duplicate/omitted day due to fixed-offset arithmetic. |
| T05 — durable persistence | Empty temporary store, fake successful provider, then reconstructed repository | Validated weather survives reopening storage. Whether a later API request reuses it depends on the freshness policy to be agreed. |
| T06 — request-time freshness | Deferred until freshness/caching review | Test the agreed age, invalidation, coverage, and outage rules with an injected clock. Do not encode the withdrawn six-hour/24-hour proposals. |
| T07 — location resolution | Missing city or country, unknown city/country pair, same city name in different countries, and duplicate settlements within one country | Require both fields; apply country filtering; return not-found or ambiguity explicitly without fetching arbitrary-city weather; internal canonical identities keep different locations separate. |
| T08 — partial provider and storage failures | Land succeeds/marine fails; malformed replacement; database write fails | Marine failure preserves land rankings; malformed replacement preserves old snapshot; persistence failure returns storage error, not unpersisted success. |
| T09 — concurrent requests | Several same-location requests against a deferred fake provider | No corrupt or mixed snapshots. Coalescing, call-count, and backoff assertions are deferred until the freshness design is agreed. |
| T10 — actual GraphQL contract | Execute query against real schema/service, fake provider, temporary database | Seven chronological dates, each with four ranked activity entries; schema types, applicability/data statuses, stable error codes, and freshness metadata are correct. |

Phase 2 adds table-driven tests immediately below/at/above scoring thresholds. Add an applicability test: known impossible activity remains present with null score and NOT_APPLICABLE; missing geographic evidence remains unknown; missing marine weather is not misclassified as impossibility. Phase 3 checks unit mismatches, unequal array lengths, nulls, duplicate/missing timestamps, non-finite numbers, and distant marine grids. Tests never depend on live forecasts for expected scores. A live smoke check only verifies integration/coverage and is reported separately.

## Evidence consulted

- [Weather Forecast API](https://open-meteo.com/en/docs): coordinate-based forecasts; default seven-day horizon and configurable forecast length. Explicitly request needed variables/horizon rather than relying on defaults.
- [Geocoding API](https://open-meteo.com/en/docs/geocoding-api): multiple candidate locations with IDs, coordinates, country/admin metadata, and timezone. An omitted results list is not necessarily a transport error.
- [Marine API](https://open-meteo.com/en/docs/marine-weather-api): wave data and returned grid coordinates; grid center can differ from requested coordinates. Documentation describes fixed-offset ISO timestamps and recommends Unix timestamps plus timezone conversion for DST-aware use. Forecast-length prose/table defaults differ, so explicitly request seven days and validate returned coverage.

Documentation supports source capabilities, not our product thresholds or freshness choices. In Phase 3, verify the exact requested weather variables, units, model coverage, and actual seven-day marine availability with a small response sample. Do not assume all fields are populated everywhere.

## Change summary for this phase

- Read and visually checked the two-page PDF; recorded explicit requirements separately from proposals.
- Added the product/domain/data question register, proposed flow, incremental implementation gates, and core test cases.
- Added an honest planning-only README. No runtime code or executable tests added; no tests run.
- Remaining review: scope/ranking semantics, geographic limitations, scoring policy, and freshness choices.

## Prompts for continuing the work

### Start Phase 1 after review

“Read NOTES.md and README.md. Work only on Phase 1: agree applicability evidence, the shared scoring scale and rules, today’s activity window, and example input/output contracts; establish the minimal runtime and test setup. Keep storage/caching policy deferred. Do not implement the ranking engine yet. Update notes with decisions, actual setup checks, and open questions. Stop for review before Phase 2.”

### Continue a later phase

“Read the current notes and previous phase summary. Implement only Phase N using test-first development. Preserve agreed behavior, add meaningful acceptance tests, run the existing suite, and update NOTES.md/README.md to match the actual project. Summarize changes, test results, assumptions changed, and deferred items. Stop for review before the next phase.”

Keep future notes factual: user-visible prompts, decisions, commands/results, corrections, and cuts. Do not fabricate session history or private reasoning.

## Session 3 — Incremental implementation plan

Expanded the plan into seven implementation/design increments following the completed initial review. Each phase now specifies scope, tests or review evidence, exit criteria, and a review checkpoint. Domain tests precede domain implementation; external data precedes storage integration; request-time freshness is explicitly reviewed before persistence policy is implemented. README links to the authoritative plan. No runtime code or executable tests added; no application tests run.

## Session 4 — Phase 1 input and geographic scope

Confirmed with the user:

- Both city/town and country are required public inputs.
- “At this location” means the city/town itself. No expansion to nearby destinations.
- Exact client latitude/longitude, reverse geocoding, and travel-radius behavior are potential future extensions only. Internally resolved coordinates are still needed for forecast retrieval.
- Updated location questions, proposed API operation, flow, and input acceptance test to match this scope.

Remaining Phase 1 details: country name versus code; handling same-name settlements within one country (explicit ambiguity proposed); geographic evidence for applicability; exact score rules; and today's activity window. Restricting the input to a town does not itself establish whether skiing or surfing is possible there.

No implementation, dependencies, or executable tests added. No application tests run.

## Session 5 — Phase 1 input contract and executable tests

### Scope and status

User authorized tests and the minimum implementation for the discussed Phase 1. Completed the agreed city/country input contract and test setup, plus the pure zero/one/multiple-match result helper. No ranking engine, server, provider adapter, database, or caching implementation. The broader Phase 1 product-contract checklist still has open applicability, scoring, and time-window decisions; do not claim the whole checklist is finished.

### Changes

- Added package.json, package-lock.json, .nvmrc, and .gitignore. Selected the installed Node 25.8.2 and npm 11.11.1 for reproducibility. Runtime choice is locally verified, not a claim about recommended production/LTS versions.
- Used dependency-free JavaScript ES modules with JSDoc and the built-in Node test runner. TypeScript was a proposal, not an agreed requirement; no compiler or external runner was introduced for this small increment.
- Added src/location-contract.js: validateLocationInput returns normalized city/countryCode or field-level BAD_USER_INPUT issues. Required strings only; unknown fields rejected; city bounded to 100 code points after NFC/whitespace normalization; country format is two ASCII letters, normalized uppercase.
- Added classifyLocationMatches for already validated, country-filtered, deduplicated inputs: NOT_FOUND, RESOLVED, or AMBIGUOUS. It does not fetch or choose arbitrarily among candidates. The provider adapter will own validation/filtering/deduplication.
- Added test/location-contract.test.js with 11 tests covering valid input, normalization and Unicode, required fields/types, non-object input, country format, length limits, unsupported extensions, multiple issues, and match cardinality.
- Initialized Git in /Users/vinitraut/dev/collinson. The original repository had no commits, so no history needed migration; original metadata was left intact. No commits, remote, push, or publication created.
- Updated README with actual commands, examples, implemented behavior, and limitations.

### Test-first evidence

1. Wrote the tests and exported function stubs throwing “Not implemented.”
2. Ran npm test: 11 tests failed, 0 passed, because the implementation was absent.
3. Implemented only input validation/normalization and match classification.
4. Ran npm test: 11 passed, 0 failed.
5. Ran npm run check: passed syntax checks for source and tests. This is not type checking.
6. Generated a dependency-free package lock using npm install --package-lock-only --ignore-scripts --offline.

### Assumptions and limitations for review

- The 100-code-point city limit and explicit rejection of extra fields are small contract choices introduced here.
- Two-letter format validation is not ISO country-list membership validation. A well-shaped but nonexistent code can pass syntax checking; the later adapter must not treat it as proof of a real country or silently drop the country filter.
- Candidate classification assumes normalized matches for the requested country. It is a tested boundary helper, not implemented geocoding.
- No actual GraphQL query or seven-day ranking is available yet. No live API or forecast tests were run.
- Applicable versus impossible activities still need geographic evidence. Score weights/thresholds, tie policy, and today's full-window/remaining-hours behavior still need final agreement before Phase 2.
- Storage, freshness, TTL, caching, invalidation, and outage behavior remain deferred to Phase 4.

Next review: inspect this input-contract increment, then settle the remaining Phase 1 product rules before starting Phase 2.

## Session 6 — Phase 2 pure ranking engine (2026-12-13)

### Approved scope

The user accepted the full 09:00–18:00 destination-local window, unknown applicability where evidence is insufficient, and the simple Good (3) / Okay (2) / Poor (1) threshold table from the conversation. The detailed 0–100 weighted proposal is superseded. Implemented exactly the reviewed factors and boundaries; README contains the canonical human-readable table.

### Implementation

- src/scoring.js: separate rules per activity, poorest-factor selection, indoor alternative rule, metric-level explanations, and explicit null/status behavior. Applicability is provided per activity; absent evidence defaults to unknown. Missing required inputs prevent scoring even when another available factor is Poor.
- src/daily-window.js: seven destination-local calendar dates; normalized 09:00-inclusive to 18:00-exclusive hourly aggregation; means/sums/maxima/minimum as agreed. Missing/duplicate intervals invalidate coverage, while missing individual measurements only invalidate dependent metrics. Destination timezone is mandatory.
- src/ranking.js: pure assembly of seven chronological dates with four entries each, scored-first ordering, alphabetical activity-ID tie breaks, scoring version, aggregated metrics, and a clock captured once. Today remains the full window even after it ends.
- Added three test files for scoring boundaries, window/date aggregation, and complete ranking behavior. Updated package syntax-check script to cover all source/test files. No new dependencies.
- Updated README and active requirements notes; preserved earlier session history rather than rewriting the original decisions.

### TDD and verification

1. Added 27 Phase 2 tests and exported stubs. First npm test: 38 total, 11 existing tests passed, 27 new tests failed.
2. Implemented the pure engine. npm test: all 38 passed; npm run check passed.
3. Review identified that Intl could default to the host timezone when destination timezone was omitted. Added a regression assertion first: daily-window suite had 7 passed, 1 failed.
4. Added an explicit timezone guard. Final npm test: 38 passed, 0 failed; npm run check passed.

Boundary cases include exact temperature, snow, wave, rain, and wind limits; zero versus null snow; one Poor factor; indoor preference; unsupported applicability; half-hour offsets; DST start/end; UTC/local midnight and year rollover; incomplete and duplicate hourly intervals; partial marine data; missing forecast days; and input immutability.

### Important input boundary

Normalized input rows are hourly intervals starting at startTime (UTC epoch milliseconds), aligned to destination-local hours. precipitationMm is the total for that interval, not blindly the API value stamped at its start. Phase 3 must account for preceding-hour accumulations, provider sample alignment, and land/marine timestamp joins. The engine deliberately does not accept raw API payloads.

There must be exactly nine unique, aligned, contiguous real-hour intervals for local 09..17. For unusual timezone changes inside that activity window, unverifiable coverage is unavailable rather than estimated. Invalid timezone/date/internal timestamps are programming/adapter errors raised as RangeError; GraphQL mapping is deferred.

### Limits and next step

Phase 2 has no network, database, cache, GraphQL server, or real-world applicability classifier. With no applicability evidence, all activities remain unknown even with perfect weather; tests supply explicit applicability fixtures. This implements the user's chosen conservative policy. No live-provider, freshness, or storage claims are made.

Ready for Phase 2 review. Start Phase 3 only after review: city/country resolution and Open-Meteo adapters with normalized weather input, while keeping unsupported applicability unknown. Storage, refresh, TTL, invalidation, and stale fallback remain Phase 4 decisions.

## Session 7 — Phases 3 and 4: Open-Meteo, persistence, cache (2026-12-13)

### User decisions and scope

User approved one-hour forecast TTL, no expired-data fallback, and SQLite behind a database-swappable design, and explicitly requested Phases 3 and 4 together with tests first. The previously proposed supporting defaults were implemented: seven-day successful/ambiguous geocoding TTL, ten-minute not-found TTL, five-second provider timeout, and thirty-second failure backoff extended by Retry-After. These are application choices, not provider requirements.

### Implementation and extension boundary

- src/adapters/open-meteo.js: injectable-fetch client for Geocoding, Weather Forecast, and Marine. Explicit country filter, populated-place results, ID deduplication, validated coordinates/timezone, metric units, explicit local date horizon, Unix timestamps, and preceding-hour precipitation alignment. Raw payloads are validated before storage; explicit missing values remain null. Fixed API endpoints; no client-controlled provider URL.
- src/repositories/contract.js: asynchronous plain-object repository contract. getSearch/putSearch, getForecast/putForecast, and close keep cache/business rules independent of SQLite. PostgreSQL is not implemented but can replace the adapter without changing the service/scoring engine.
- src/repositories/sqlite.js: only module containing SQL. Built-in node:sqlite, schema version 1, three tables, transactional location/search writes, atomic latest-snapshot replacement, WAL, bounded busy timeout. Read/write/init errors become STORAGE_ERROR.
- src/ranking-service.js: input validation, persistent lookup caching, canonical forecast keys, source-specific TTLs, config/date-range invalidation, coalesced requests, failure backoff, no expired fallback, timestamp joins, injected applicability, and pure ranking orchestration. Rankings themselves are never cached or persisted.
- src/errors.js: shared controlled error codes; no SQL/provider internals required in public messages.
- scripts/rank.js: optional runnable local CLI for live retrieval/persistent reuse; no GraphQL server. Database file is ignored by Git. scripts/check.js recursively syntax-checks all source/test/scripts.
- Tests cover adapter boundaries, repository semantics, cache policy, and full fake-HTTP-to-SQLite integration. The same application service works with an async in-memory repository, demonstrating the database boundary without inventing a second production adapter.

### Cache details and guarantees

Forecast expires exactly one hour after fetch completion. A ranking captures evaluation time once, uses the destination's seven dates, and rejects snapshots that expired while another source was being fetched. FetchedAt is retrieval time, not forecast model generation time; generationtime_ms is not a model timestamp. Returned source metadata contains fetchedAt/expiresAt, requested dates, and actual grid coordinates.

A date outside the prior attempted horizon forces one refresh even before TTL expiry. Known missing measurements or a truncated valid response are retained until expiry, so unsupported coverage does not cause endless refetches. Changed coordinates/timezone/provider version invalidate snapshots; scoring/applicability changes recalculate results without refetching weather.

Successful snapshot writes are atomic and malformed refreshes cannot overwrite previous data. Expired snapshots may remain on disk for diagnosis/replacement but cannot be returned. Land failure with no fresh land snapshot is UPSTREAM_UNAVAILABLE. Marine failure can return PARTIAL with fresh land; no usable measurements at all is an upstream error, independently of applicability. Storage failure does not fall back to unpersisted success.

Concurrent fetch sharing/backoff are scoped to one service instance, not distributed. Expired backoff entries are cleaned on requests. Latest-only forecast snapshots are retained per location/source; inactive locations/searches have no automatic pruning yet.

### Test-first and verification evidence

1. Added 23 new adapter/repository/cache tests with implementation stubs. Initial npm test reported 62 entries: 38 existing tests passed, 23 new tests failed, and a helper module was counted as an empty passing file. Updated the test glob to test/*.test.js so helpers no longer count as tests.
2. Implemented the adapters/repository/service. All 61 actual tests passed; syntax checks passed.
3. Added six component integration tests: real adapters with fake HTTP, file-backed SQLite reopen, malformed-refresh preservation, geocoding expiry, incomplete-horizon reuse, Retry-After, and expiry during a pending request (some behaviors share a test). All 67 passed.
4. Added an assertion for missing geocoding country metadata. It failed because the malformed candidate was treated as an out-of-country non-match. Added structural country-code validation; suite passed again.
5. Added an all-null-weather integration test. It failed because a structurally valid but unusable snapshot could return OK under unknown applicability. Added measurement-usability detection independent of applicability; all 68 tests now pass.
6. Final npm test: 68 passed, 0 failed. npm run check: passed. No network is needed by automated tests; databases are in memory or temporary directories and cleaned up.

### Separate live smoke check

First checked actual Weather API units/timestamps for Mumbai with Asia/Kolkata: response was HTTP 200, 168 hourly samples, timestamps aligned to local whole hours (UTC :30), with Celsius/mm/km/h/meters as expected.

Then executed the real client -> service -> temporary SQLite flow for Mumbai/IN, using default unknown applicability. Result OK with dates 2026-12-13 through 2026-12-19 and both weather/marine sources fresh. Three initial upstream requests (geocoding + weather + marine). Closed/reopened SQLite and reconstructed the service; repeat result OK with zero additional provider requests. Temporary database removed afterward. This verifies integration/reuse, not forecast accuracy or geographic activity availability.

### Review limits and next phase

No geographic applicability dataset is installed. Default live results therefore retain UNKNOWN_APPLICABILITY for all activities; explicit evidence fixtures test the scoring path. This is the user-approved conservative behavior, not a hidden inference from marine or snow data. A future application can inject applicabilityFor(location) without changing cache/storage code.

No GraphQL server, HTTP response mapping, PostgreSQL adapter, distributed locking, production retention job, or deployment was added. No automatic publication or commits. Phases 3 and 4 are ready for review; stop here before Phase 5 GraphQL wiring.

References: Open-Meteo Geocoding/Weather/Marine documentation linked in README; built-in SQLite API checked against official Node 25 documentation and the installed Node 25.8.2 runtime. The pinned runtime's SQLite module is release-candidate status; no external SQLite dependency was introduced.

## Git workflow update

User requested Git and .gitignore setup before continuing Phase 5, and commits for further phases. Verified that /Users/vinitraut/dev/collinson is already an independent Git repository on main, with no commits yet. Expanded .gitignore to cover runtime data and logs alongside dependencies, coverage, environment files, and SQLite sidecars; .env.example and package-lock.json remain trackable.

Going forward, commit completed phase changes after the relevant tests/checks pass, with a concise phase-specific message. Do not publish or push unless requested. No initial commit was made in this setup step. Phase 5 implementation had not begun before this interruption; resume it when continuing the project.

## Session 8 — Phase 5 GraphQL integration (2026-12-14)

### Scope and history

User authorized Phase 5 tests first, minimal GraphQL implementation, verification, and a commit. The prior write attempt was not executed because automatic approval review hit a usage limit. After the user resumed, verified that no GraphQL implementation had been written and the worktree was clean. Existing baseline commit was b9c3422; it was preserved.

### Changes

- Pinned GraphQL.js 16.15.0 as the only external dependency, with package-lock.json. Retained Node HTTP and the existing test runner; no Express/Apollo framework.
- src/graphql/schema.graphql: one activityRankings query with required city/countryCode. Typed location/outcome/activity/rating/source enums and structured ranking/metrics/reasons. Scores and missing metrics remain nullable; candidates always an array.
- src/graphql/api.js: parse/validate/execute pipeline, thin service resolver, and safe error mapping. Normal location ambiguity/not-found and partial weather remain data outcomes. Source timestamps convert to ISO strings only at the API boundary. No changes to scoring/cache/repository modules.
- src/graphql/server.js: POST /graphql JSON transport, method/path/media/body checks, 64 KiB body limit and 10,000-token parser bound, JSON/no-store responses. Request errors use 400, resolver errors use 200 plus GraphQL errors. Unexpected failures are sanitized.
- scripts/server.js and npm start: loopback port 4000 by default, configurable PORT/DB_PATH, existing application composition, and SIGINT/SIGTERM shutdown that closes the listener before SQLite. Existing CLI remains available.
- test/graphql.test.js and test/graphql-http.test.js: actual schema and loopback HTTP tests over the real application and SQLite, plus full adapter-to-GraphQL fixture integration and database reopen verification. test/helpers/graphql-query.js holds a reusable query fixture.
- Updated README with start/curl instructions, public response/error semantics, dependency/setup changes, and phase limits.

### TDD and verification

1. Added 14 new tests with API/server stubs. First npm test: 82 total, 68 existing passed, 14 new failed.
2. Implemented the schema/resolver/HTTP entry point. npm test: all 82 passed. npm run check: passed.
3. Tests cover success ordering and seven dates, freshness serialization, input validation before I/O, domain field issues, not-found/ambiguity without weather calls, unknown/impossible applicability, marine partial results, sanitized operational/unexpected errors, syntax/schema failures, named operations/selection sets, malformed envelopes/JSON, transport boundaries, and persistent reuse after reopening.

### Live server check

Executed a separate smoke check on 2026-12-14: started scripts/server.js with PORT=0 and a temporary SQLite file, sent a real Mumbai GraphQL request, shut down via SIGTERM, and started a second process against the same file. Both requests succeeded with status OK and seven dates (2026-12-14 through 2026-12-20). Source timestamps were identical after restart, confirming persisted reuse; both shutdowns were clean. Default activity applicability remained unknown. The temporary database and child processes were removed. Automated tests do not use live forecasts.

Final reproducibility check: npm ci --ignore-scripts --offline using the locked package cache succeeded; all 82 tests and syntax checks passed afterward. git diff --check passed.

### Limits and review boundary

The default service still has no geographic applicability evidence, so actual live activity scores remain null with UNKNOWN_APPLICABILITY. Fixtures explicitly establish applicability to test scored outputs. Phase 5 does not reinterpret the agreed applicability policy.

No frontend/GraphiQL, mutations/subscriptions, authentication, distributed coordination, production query-cost controls, or deployment. HTTP transport intentionally supports JSON POST only. Scoring, adapters, SQLite repository, freshness rules, and no-expired-fallback behavior are unchanged. Phase 6 has not started.

Prepared a dedicated Phase 5 commit after the passing checks, as requested. No push or publication. The previous baseline commit b9c3422 is unchanged.

## Session 9 — Phase 6 error handling and edge cases (2026-12-14)

### Scope and discoveries

User requested the next agreed phase: verify errors/edge cases and fix uncovered behavior. Continued the phase-commit workflow. Starting worktree was clean at Phase 5 commit 928a56c. No new product features, scoring thresholds, geographic applicability assumptions, database choice, TTL, or stale-fallback policy were introduced.

Initial review identified two application gaps: asynchronous applicability work occurred after freshness checks, allowing data to expire before use; and response PARTIAL status depended on activity applicability, so unknown applicability could conceal missing weather. HTTP/upload/logging/shutdown and corrupted/provider metadata checks also needed integrated evidence.

### Changes

- ranking-service.js now resolves asynchronous applicability before retrieving/checking forecasts. It still captures request evaluation time once. Missing daily metrics produce PARTIAL independently of applicability; unknown statuses and null scores remain explicit.
- Open-Meteo adapter cancels unused HTTP error bodies and validates optional region text before caching location candidates.
- SQLite repository validates persisted forecast structure after parsing JSON and returns STORAGE_ERROR on corruption, preserving the repository error contract.
- GraphQL HTTP server adds an explicit ten-second body deadline with 408 responses, handles aborted uploads without writing to a destroyed response, closes oversized/timed-out connections, and logs only status/duration/public error codes.
- closeGraphQLServer drains normal requests with a fifteen-second forced-connection bound. Responses completed during shutdown close keep-alive connections instead of waiting for the force timer. Server entry point records shutdown outcome and handles close failures without unhandled promise rejection.
- Added test/phase6.test.js and test/server-lifecycle.test.js. Updated README operational behavior and verification summary.

### Test-first evidence

1. Added 13 targeted regressions before fixes. Initial suite: 95 total, 86 passed, 9 failed (the 82 existing tests remained passing; four new scenarios already worked).
2. Implemented the targeted fixes. 94 of 95 passed; the graceful-drain test exposed a keep-alive connection lingering until the forced-close timer.
3. Added Connection: close to responses completed while the server is closing. All 95 tests passed.
4. Added four final cases for invalid port/SQLite startup, occupied port, actual-process query/SIGTERM, and client-disconnect recovery. The disconnect test initially interpreted its intentional ECONNRESET as a failed close wait; corrected the harness to await close without rejecting the expected error.
5. Final npm test: 99 passed, 0 failed, 0 cancelled. npm run check passed. git diff --check passed.

### Scenario evidence

- Public GraphQL coalesces simultaneous upstream failures, does not return expired data, and recovers after backoff.
- Public GraphQL keeps the entire activity window for late-evening requests, changes date coverage at destination midnight, and handles the spring DST offset change without losing/duplicating a date.
- Provider metadata corruption and malformed persisted snapshot shapes are classified before public serialization. A real closed SQLite repository maps to the public STORAGE_ERROR code.
- Stalled/chunked oversized uploads, client disconnects, and subsequent requests are exercised on real loopback HTTP sockets.
- Request logs contain only event/status/duration/error-code metadata. Private query content and internal error messages are absent.
- Real subprocess tests cover invalid startup configuration, invalid SQLite files, occupied ports, a local introspection query, SIGTERM, and normal shutdown logging. Separate socket tests verify normal request draining and forced closure of unfinished uploads.

### Limits and next step

All Phase 6 checks are deterministic and use fake providers/temporary storage; no repeat live weather call was needed. Default real-world applicability remains unknown unless explicit evidence is injected. Forced shutdown bounds HTTP connections; it does not add a new cancellation protocol to the service, and pending provider calls retain their existing timeout bounds. There are still no distributed locks, production query-cost/rate-limit system, or authentication layer in this local take-home.

Phase 6 is ready for review and a dedicated commit. Do not start Phase 7 or push/publish automatically.


## Session 10 — Phase 7 final verification and handoff (2026-12-14)

### Request and scope

User prompt: “Looks good, let's proceed with Phase 7 - final verification and handoff according to the assignmnt doc. Verify a clean install, finalize README.md and NOTES.md, run all tests, commit the changes, and summarize for review.” The user subsequently asked to continue after an automatic approval-review usage limit prevented execution.

This phase changes documentation only. No scoring, applicability, TTL, database, or GraphQL behavior was changed. README now provides portable setup commands, a weather-and-activities query, approved thresholds, cache/error behavior, source attribution, and explicit limitations. Historical sessions remain intact as the actual incremental working record.

### Verification evidence

- Cloned tracked commit `4b4eef5` into `/tmp/collinson-phase7-clean` using `git clone --no-hardlinks`; no working-directory dependencies, ignored database, or local configuration were copied.
- The first install invocation accidentally ran from `/tmp` instead of the clone and failed because no lockfile existed there. Corrected the working directory; no repository fix was needed. Automatic approval review then hit a usage limit before execution; the user requested continuation and the approval retry succeeded.
- In the clean clone: Node `v25.8.2`, npm `11.11.1`; `npm ci --cache /tmp/collinson-phase7-npm-cache` installed the single dependency using a fresh cache and reported zero vulnerabilities.
- `npm test`: 99 passed, 0 failed, 0 cancelled, 0 skipped. `npm run check`: passed. There is no compilation or TypeScript check configured.
- Live smoke: started `scripts/server.js` on an ephemeral loopback port with the default new `data/rankings.sqlite`; queried Mumbai through GraphQL; received `OK`, seven dates December 14–20, and four activity entries per date. Weather fetched at `2026-12-14T09:25:59.384Z`; marine at `2026-12-14T09:26:01.124Z`, each with exactly one-hour expiry. Repeating the query and restarting against the same SQLite file preserved both source objects. Both server processes shut down via SIGTERM with exit code 0.
- Reviewed tracked files and ignore rules: only source, tests, lockfile, runtime pin, and project documentation are tracked; runtime databases, dependencies, environment files, and logs are excluded.

### Assignment fit and remaining decisions

Node.js, GraphQL, Open-Meteo retrieval, durable storage/cache, seven destination-local dates, four activity entries, and deterministic threshold scoring with explicit applicability evidence are implemented and verified. No frontend is included, as requested.

The default live server still returns `UNKNOWN_APPLICABILITY`/null scores for all activities because no geographic evidence source is installed. Thus it does not yet provide usable live ranked recommendations without injected evidence. This is the agreed conservative policy, not a claim of full assignment functional completion. Before submission, review whether to add a minimal evidence source or explicitly revise the applicability assumption. No availability evidence was invented during handoff.

Public GitHub publication and notification of the exercise author remain pending separate authorization. PostgreSQL support is an extension boundary, not an implemented adapter. Distributed caching, authentication, deployment, and inactive-record pruning remain outside this take-home scope.

### Suggested next session prompt

“Review the Phase 7 handoff and the remaining applicability gap. Agree a minimal evidence policy before changing code; then add focused tests first, implement only that policy, verify, and commit. Keep the one-hour TTL and no-expired-data fallback unchanged.”


## Session 11 — Submission preparation (2026-12-14)

User accepted the proposed separation of weather suitability from geographic applicability and asked to prepare the public GitHub submission, preserving the actual working record and a short README.

The earlier design made unknown applicability suppress all live scores. We identified that as a gap against the assignment. The approved revision keeps an independent `applicability` field: unknown evidence permits weather scoring, known impossibility suppresses the recommendation, and missing weather remains unavailable. We did not invent a venue dataset. Existing thresholds, seven-day windows, SQLite persistence, one-hour TTL, and no-expired-fallback policy are unchanged. The scoring contract is now `simple-v2`; GraphQL exposes the new enum/field and no longer uses UNKNOWN_APPLICABILITY as a scoring status.

Tests were updated first for default/unknown evidence, explicit applicability, known impossibility, missing measurements, ranking order, and GraphQL serialization. The initial red suite showed expected failures, including schema validation failures before the new field existed; some HTTP test resources remained open on those early failures, so that run was interrupted. After implementation, the full suite completed: 100 passed, zero failed/cancelled/skipped. Syntax checks passed. No red-run total is claimed.

README now explains weather suitability versus availability prominently, while earlier notes are retained rather than rewritten into a retrospective. A geographic dataset was deliberately deferred: the exercise can provide weather suitability without claiming venue access. Public publishing is part of this submission request; notification to the assignment author has not been sent because no explicit sending instruction or recipient was provided.

Live verification after the revision: Mumbai returned OK and seven dates. The first date produced surfing Good (3), indoor/outdoor sightseeing Okay (2), and skiing Poor (1), all with applicability UNKNOWN. These are weather assessments, not claims about venue access.

Publication attempt: automatic approval review blocked creating the public repository and pushing history because the exact destination and payload require explicit user confirmation. No repository was created or pushed by that attempt. Proposed destination: vin18/collinson-activity-ranking, including tracked source, documentation, and commit history.


## Session 12 — TypeScript migration (2026-12-14)

User prompt: “Refactor this project from javascript to typescript.” The user later asked to continue after automatic approval review reached a usage limit; the retry succeeded.

Migrated application modules, scripts, fixtures, and tests to TypeScript. Chose strict checking with NodeNext ESM resolution and compilation into ignored `dist/`; existing `.js` import specifiers resolve to `.ts` source and remain valid in emitted JavaScript. Added explicit domain types, provider/service interfaces, and an actual repository interface implemented by SQLite. External input and provider JSON remain runtime-validated; TypeScript does not replace those checks. No `any`, `ts-ignore`, or `ts-nocheck` escape hatches were added. Malformed-input tests retain deliberate casts so runtime rejection remains covered.

The initial compiler run exposed missing annotations, nullable values, GraphQL's formatted versus internal error types, and invalid test doubles. Fixed those issues under strict checking rather than disabling compiler checks. Test helper assertions narrow valid GraphQL results, and test doubles implement the repository/provider contracts. Existing business thresholds, applicability behavior, GraphQL SDL, one-hour TTL, no-expired-data policy, and database schema were preserved.

Build tooling uses pinned TypeScript 7.0.2 and Node type definitions 25.9.13; the runtime remains Node 25.8.2/npm 11.11.1. `npm run check` now runs `tsc --noEmit`; `npm run build` compiles and copies the SDL next to the emitted GraphQL module. `npm start`, `npm run rank`, and `npm test` build first and execute emitted JavaScript. The lifecycle tests launch the emitted server relative to their own compiled location. The old JavaScript syntax-check script is removed.

Reference consulted: [TypeScript's Node compiler guidance](https://www.typescriptlang.org/docs/handbook/modules/guides/choosing-compiler-options.html). Full regression suite: 100 passed, zero failed/cancelled/skipped after compilation. Clean-install verification is recorded below. README stays brief; historical JavaScript commands in prior sessions describe the project at that time.


Final verification used a fresh temporary project copy containing only source, tests, scripts, package/lock/config files, and documentation, with no node_modules, dist, or local database. `npm ci` with a new cache succeeded (zero reported vulnerabilities); `npm run check` and `npm test` passed: 100 passed, zero failed/cancelled/skipped. No compiler checks were disabled.

From that clean install, `npm run rank -- --city Mumbai --countryCode IN --db ./data/smoke.sqlite` returned OK and seven dates. `npm start` compiled and served the GraphQL endpoint on an ephemeral port, returning HTTP 200 and the same persisted weather fetch timestamp. The first date's ratings were surfing Good (3), indoor/outdoor sightseeing Okay (2), skiing Poor (1), with applicability UNKNOWN. The smoke server was stopped after verification. Source maps and the SDL are present in the build; generated output remains ignored. README documents the build/type-check commands without expanding the submission scope. Migration is committed locally; no push was requested in this step.
