import test from 'node:test';
import assert from 'node:assert/strict';
import { createOpenMeteoClient } from '../src/adapters/open-meteo.js';
import { location, dates, input, response, geocodingPayload, forecastPayload } from './helpers/fixtures.js';

const errorCode = (code: string) => (error: unknown) => error instanceof Error && 'code' in error && error.code === code;

test('geocodes using explicit country filtering, validates settlements, and deduplicates IDs', async () => {
  let requested: URL | undefined;
  const payload = geocodingPayload();
  payload.results.push({ ...payload.results[0] }, { ...payload.results[0], id: 99, country_code: 'US' }, { ...payload.results[0], id: 100, feature_code: 'MT' });
  const client = createOpenMeteoClient({ fetchImpl: async url => { requested = new URL(url); return response(payload); } });
  assert.deepEqual(await client.geocode(input), [location]);
  assert.equal(requested!.searchParams.get('countryCode'), 'IN');
  assert.equal(requested!.searchParams.get('name'), 'Mumbai');
  assert.equal(requested!.searchParams.get('count'), '100');
});

test('geocoding preserves ambiguity and treats omitted results as no match', async () => {
  const payload = geocodingPayload(); payload.results.push({ ...payload.results[0], id: 2, admin1: 'Other region' });
  assert.equal((await createOpenMeteoClient({ fetchImpl: async () => response(payload) }).geocode(input)).length, 2);
  assert.deepEqual(await createOpenMeteoClient({ fetchImpl: async () => response({}) }).geocode(input), []);
});

test('rejects malformed geocoding rather than caching it as not-found', async () => {
  for (const payload of [{ results: {} }, geocodingPayload({ timezone: 'invalid/zone' }), geocodingPayload({ latitude: 200 }), geocodingPayload({ country_code: undefined })]) {
    await assert.rejects(createOpenMeteoClient({ fetchImpl: async () => response(payload) }).geocode(input), errorCode('UPSTREAM_INVALID_RESPONSE'));
  }
});

test('weather adapter requests explicit units/dates and aligns preceding-hour precipitation', async () => {
  let requested: URL | undefined;
  const payload = forecastPayload(); payload.hourly.precipitation[10] = 2;
  const client = createOpenMeteoClient({ fetchImpl: async url => { requested = new URL(url); return response(payload); } });
  const result = await client.forecast({ location, source: 'weather', dates });
  assert.equal(requested!.searchParams.get('timezone'), 'Asia/Kolkata');
  assert.equal(requested!.searchParams.get('timeformat'), 'unixtime');
  assert.equal(requested!.searchParams.get('start_date'), dates[0]);
  assert.equal(requested!.searchParams.get('end_date'), dates.at(-1));
  assert.equal(requested!.searchParams.get('wind_speed_unit'), 'kmh');
  assert.equal(result.hourly[9].startTime, Date.parse('2026-12-13T03:30:00Z'));
  assert.equal(result.hourly[9].precipitationMm, 2);
  assert.equal(result.hourly[10].precipitationMm, 0);
  assert.equal(result.hourly.at(-1)!.precipitationMm, null);
  assert.equal(result.hourly[9].temperatureC, 20);
  assert.equal(result.hourly[9].snowDepthM, 0.4);
  assert.deepEqual(result.requestedDates, dates);
});

test('marine adapter selects wave data and preserves explicit nulls', async () => {
  let requested: URL | undefined;
  const payload = forecastPayload('marine'); payload.hourly.wave_height[9] = null;
  const client = createOpenMeteoClient({ fetchImpl: async url => { requested = new URL(url); return response(payload); } });
  const result = await client.forecast({ location, source: 'marine', dates });
  assert.equal(requested!.hostname, 'marine-api.open-meteo.com');
  assert.equal(requested!.searchParams.get('hourly'), 'wave_height');
  assert.equal(result.hourly[9].waveHeightM, null);
});

test('rejects bad units, unequal arrays, duplicate timestamps, and nonnumeric or negative measurements', async () => {
  const changes: ((payload: ReturnType<typeof forecastPayload>) => void)[] = [p => p.hourly_units.snow_depth = 'cm', p => p.hourly.wind_speed_10m.pop(),
    p => p.hourly.time[1] = p.hourly.time[0], p => p.hourly.temperature_2m[0] = '20',
    p => p.hourly.precipitation[0] = -1, p => p.hourly.time[0] = null as unknown as number];
  for (const change of changes) {
    const payload = forecastPayload(); change(payload);
    await assert.rejects(createOpenMeteoClient({ fetchImpl: async () => response(payload) }).forecast({ location, source: 'weather', dates }), errorCode('UPSTREAM_INVALID_RESPONSE'));
  }
});

test('timestamp gaps remain gaps and do not shift precipitation by array position', async () => {
  const payload = forecastPayload();
  for (const values of Object.values(payload.hourly)) values.splice(10, 1);
  const result = await createOpenMeteoClient({ fetchImpl: async () => response(payload) }).forecast({ location, source: 'weather', dates });
  assert.equal(result.hourly[9].precipitationMm, null);
  assert.equal(result.hourly.length, 167);
});

test('maps HTTP errors and malformed JSON to controlled errors without automatic retries', async () => {
  for (const status of [400,429,500]) {
    let calls = 0;
    const client = createOpenMeteoClient({ fetchImpl: async () => { calls++; return response({ reason: 'provider detail' },status, {'Retry-After':'120'}); } });
    await assert.rejects(client.geocode(input), error => error instanceof Error && 'code' in error && error.code === 'UPSTREAM_UNAVAILABLE' && (status !== 429 || ('retryAfterMs' in error && error.retryAfterMs === 120000)));
    assert.equal(calls,1);
  }
  await assert.rejects(createOpenMeteoClient({ fetchImpl: async () => new Response('not json') }).geocode(input), errorCode('UPSTREAM_INVALID_RESPONSE'));
});

test('bounds fetch and response-body waits even if an injected client ignores abort', async () => {
  const never = () => new Promise<never>(() => {});
  await assert.rejects(createOpenMeteoClient({ timeoutMs: 10, fetchImpl: never }).geocode(input), errorCode('UPSTREAM_UNAVAILABLE'));
  await assert.rejects(createOpenMeteoClient({ timeoutMs: 10, fetchImpl: async () => ({ ok: true, json: never }) }).geocode(input), errorCode('UPSTREAM_UNAVAILABLE'));
});
