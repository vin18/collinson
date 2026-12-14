# Seven-day activity rankings

A TypeScript backend using Node.js + GraphQL that accepts a city/town and country, then ranks **skiing, surfing, outdoor sightseeing, and indoor sightseeing** for each of the next seven days. It uses Open-Meteo weather and marine forecasts, persisted in SQLite with a one-hour cache. No frontend is included.

## Run

Use Node **25.8.2** (`.nvmrc`) and npm **11.11.1**. From the repository directory:

```sh
nvm use # optional if the required Node version is already active
npm ci
npm start
```

`npm start` compiles TypeScript into `dist/` before starting the server.

The API runs at `http://127.0.0.1:4000/graphql`. SQLite is created automatically at `./data/rankings.sqlite`; override with `PORT` or `DB_PATH`. Live requests require internet access, but no API key or separate database server.

```sh
curl -sS http://127.0.0.1:4000/graphql \
  -H 'Content-Type: application/json' \
  --data-binary '{"query":"{ activityRankings(input: {city: \"Mumbai\", countryCode: \"IN\"}) { status ranking { days { date activities { activity applicability status score rating } } } } }"}'
```

See the [GraphQL schema](src/graphql/schema.graphql) for weather metrics, location candidates, source timestamps, and scoring reasons. CLI alternative: `npm run rank -- --city Mumbai --countryCode IN`.

```sh
npm test      # compile and run 100 tests; no external API calls
npm run check # strict TypeScript type checking
npm run build # compile code and copy the GraphQL schema into dist/
```

Clean installation, live forecasts, and persistent cache reuse across server restarts have been verified.

## Main assumptions

- Input is a city/town plus a two-letter country code. Ambiguous locations return candidates; we never silently choose the first match. Coordinates and nearby-location searches are out of scope.
- Seven days includes today in the destination timezone. Each day uses the full **09:00–18:00** window, even when requested later that day.
- Weather suitability uses simple thresholds: **Good (3), Okay (2), Poor (1)**. The poorest factor determines an outdoor activity's rating; indoor sightseeing is Good when outdoor weather is Poor, otherwise Okay. No weighted formula.
- Weather suitability and geographic applicability are separate. Unknown venue availability does not block weather scoring. Known-impossible activities remain unscored; missing required weather produces an unavailable rating. We do not infer ski facilities or beach access from forecasts.
- Forecasts are reused for one hour and rankings are recalculated per request. Expired data is never served as fallback. Partial forecasts and upstream/storage failures are handled explicitly.
- SQLite keeps setup simple; a repository interface allows another database adapter later. No venue dataset, deployment, authentication, or distributed cache was added.

## How we worked

We used AI assistance throughout, starting with PM questions and assumptions, then agreed an incremental plan: input contract → scoring → Open-Meteo → persistence/cache → GraphQL → error cases → handoff. Each implementation phase used focused tests first, followed by implementation, verification, and review.

[NOTES.md](NOTES.md) preserves the session prompts, planning, decisions, failed tests, fixes, and changes of direction. For example, we initially blocked scoring when applicability was unknown; review showed that this prevented useful live rankings, so we separated weather suitability from availability. We chose simple thresholds over weighted formulas and SQLite over a separate database service to keep the exercise focused. Git history records the implementation increments. Earlier notes remain as written rather than being rewritten into a polished retrospective.

Data: [Open-Meteo weather](https://open-meteo.com/en/docs), [marine](https://open-meteo.com/en/docs/marine-weather-api), and [geocoding](https://open-meteo.com/en/docs/geocoding-api) (based on GeoNames). Provider acknowledgements are in the linked documentation.
