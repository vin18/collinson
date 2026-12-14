import { rankingResult } from './helpers/graphql-result.js';
import type { Issue } from '../src/types.js';
import type { TestContext } from 'node:test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGraphQLApi } from '../src/graphql/api.js';
import { createRankingService } from '../src/ranking-service.js';
import { createOpenMeteoClient } from '../src/adapters/open-meteo.js';
import { SqliteRepository } from '../src/repositories/sqlite.js';
import { ServiceError } from '../src/errors.js';
import { input, location, applicable, fakeClient, geocodingPayload, forecastPayload, response } from './helpers/fixtures.js';
import { rankingQuery } from './helpers/graphql-query.js';

function setup(t: TestContext, applicability = applicable) {
  const repository = new SqliteRepository(':memory:'); t.after(() => repository.close());
  const client = fakeClient();
  const service = createRankingService({ repository, client, now: () => new Date('2026-12-13T05:00:00Z'), applicabilityFor: () => applicability });
  return { client, api: createGraphQLApi({ service }) };
}
const request = { query: rankingQuery, variables: { input } };

test('GraphQL returns seven ranked days, reasons, and ISO source freshness; repeat queries reuse storage', async t => {
  const { api, client } = setup(t);
  const { statusCode, body } = await api.execute(request);
  assert.equal(statusCode, 200); assert.equal(body.errors, undefined);
  const result = rankingResult(body);
  assert.equal(result.status, 'OK'); assert.deepEqual(result.candidates, []);
  assert.equal(result.location.id, String(location.id));
  assert.equal(result.ranking.days.length, 7);
  assert.equal(result.ranking.days[0].date, '2026-12-13');
  assert.equal(result.ranking.days[6].date, '2026-12-19');
  assert.equal(result.ranking.timeZone, 'Asia/Kolkata');
  assert.equal(result.ranking.evaluatedAt, '2026-12-13T05:00:00.000Z');
  assert.equal(result.sources.weather.fetchedAt, '2026-12-13T05:00:00.000Z');
  assert.equal(result.sources.weather.expiresAt, '2026-12-13T06:00:00.000Z');
  assert.deepEqual(result.ranking.days[0].activities.map(a => a.activity), ['OUTDOOR_SIGHTSEEING','SURFING','INDOOR_SIGHTSEEING','SKIING']);
  assert.ok(result.ranking.days[0].activities.every(a => a.reasons.length > 0));
  await api.execute(request); assert.deepEqual(client.calls, { geocode:1, weather:1, marine:1 });
});

test('GraphQL rejects missing/incorrect/extra input fields before provider I/O', async t => {
  const { api, client } = setup(t);
  for (const badInput of [{ city: 'Mumbai' }, { city: 42, countryCode: 'IN' }, { ...input, latitude: 19 }, null]) {
    const result = await api.execute({ query: rankingQuery, variables: { input: badInput } });
    assert.equal(result.statusCode, 400);
    assert.equal(result.body.errors![0].extensions!.code, 'BAD_USER_INPUT');
  }
  assert.equal(client.calls.geocode, 0);
});

test('domain input errors expose field issues without stack traces', async t => {
  const { api, client } = setup(t);
  const result = await api.execute({ ...request, variables: { input: { city: ' ', countryCode: 'India' } } });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.data!.activityRankings, null);
  assert.equal(result.body.errors![0].extensions!.code, 'BAD_USER_INPUT');
  assert.deepEqual((result.body.errors![0].extensions!.issues as Issue[]).map(issue => issue.field), ['city', 'countryCode']);
  assert.equal(JSON.stringify(result.body).includes('stack'), false);
  assert.equal(client.calls.geocode, 0);
});

test('not-found and ambiguous locations return explicit data outcomes without forecasts', async t => {
  for (const candidates of [[], [location, { ...location, id: 2, region: 'Other' }]]) {
    const { api, client } = setup(t); client.geocode = async () => candidates;
    const { body } = await api.execute(request); assert.equal(body.errors, undefined);
    const result = rankingResult(body);
    assert.equal(result.status, candidates.length ? 'AMBIGUOUS' : 'NOT_FOUND');
    assert.equal(result.candidates.length, candidates.length);
    assert.equal(result.location, null); assert.equal(result.ranking, null); assert.equal(result.sources, null);
    assert.equal(client.calls.weather, 0);
  }
});

test('unknown evidence exposes weather ratings while impossible activities stay unscored', async t => {
  const { api } = setup(t, { SKIING: 'NOT_APPLICABLE' });
  const { body } = await api.execute(request); assert.equal(body.errors, undefined);
  const result = rankingResult(body);
  assert.ok(result.ranking);
  const activities = result.ranking.days[0].activities;
  assert.ok(activities.filter(a => a.activity !== 'SKIING').every(a => a.score !== null && a.applicability === 'UNKNOWN'));
  assert.equal(activities.find(a => a.activity === 'SKIING')!.score, null);
  assert.equal(activities.find(a => a.activity === 'SKIING')!.status, 'NOT_APPLICABLE');
  assert.equal(activities.find(a => a.activity === 'SURFING')!.status, 'SCORED');
});

test('partial marine outage preserves land rankings and nullable source metadata', async t => {
  const { api, client } = setup(t); const original = client.forecast;
  client.forecast = async options => {
    if (options.source === 'marine') throw new ServiceError('UPSTREAM_UNAVAILABLE', 'private provider URL');
    return original(options);
  };
  const { body } = await api.execute(request); assert.equal(body.errors, undefined);
  const result = rankingResult(body);
  assert.equal(result.status, 'PARTIAL'); assert.equal(result.sources.marine.status, 'UNAVAILABLE');
  assert.equal(result.sources.marine.fetchedAt, null);
  assert.equal(result.ranking.days[0].activities.find(a => a.activity === 'SURFING')!.status, 'DATA_UNAVAILABLE');
  assert.equal(result.ranking.days[0].activities[0].score, 3);
});

test('operational and unexpected errors map to safe stable codes', async () => {
  for (const code of ['UPSTREAM_UNAVAILABLE','UPSTREAM_INVALID_RESPONSE','STORAGE_ERROR','UNRECOGNIZED']) {
    const api = createGraphQLApi({ service: { rank: async () => { throw new ServiceError(code, 'private SQL and credentials', { cause: new Error('private cause') }); } } });
    const { statusCode, body } = await api.execute(request);
    assert.equal(statusCode, 200); assert.equal(body.data!.activityRankings, null);
    assert.equal(body.errors![0].extensions!.code, code === 'UNRECOGNIZED' ? 'INTERNAL_SERVER_ERROR' : code);
    assert.equal(JSON.stringify(body).includes('private'), false);
  }
  const api = createGraphQLApi({ service: { rank: async () => { throw new Error('secret'); } } });
  const { body } = await api.execute(request);
  assert.equal(body.errors![0].message, 'Internal server error.');
});

test('syntax/schema errors and unsupported mutations do not invoke the service', async () => {
  let calls = 0; const api = createGraphQLApi({ service: { rank: async () => { calls++; throw new Error('Must not be called'); } } });
  for (const [query, code] of [['{', 'GRAPHQL_PARSE_FAILED'], ['{ unknownField }', 'GRAPHQL_VALIDATION_FAILED'], ['mutation { activityRankings(input: {city:"Mumbai",countryCode:"IN"}) {status} }','GRAPHQL_VALIDATION_FAILED']]) {
    const result = await api.execute({ query }); assert.equal(result.statusCode, 400);
    assert.equal(result.body.errors![0].extensions!.code, code);
  }
  assert.equal(calls, 0);
});

test('named operations and selection sets work; ambiguous operation selection is an input error', async t => {
  const { api } = setup(t);
  const query = 'query First { __typename } query Second($input:LocationInput!) { activityRankings(input:$input) {status} }';
  const { body } = await api.execute({ query, operationName: 'Second', variables: { input } });
  assert.deepEqual(JSON.parse(JSON.stringify(body)), { data: { activityRankings: { status: 'OK' } } });
  const invalid = await api.execute({ query, variables: { input } });
  assert.equal(invalid.statusCode, 400); assert.equal(invalid.body.errors![0].extensions!.code, 'BAD_USER_INPUT');
});

test('rejects malformed GraphQL request envelopes', async t => {
  const { api, client } = setup(t);
  for (const envelope of [null, [], {}, { query: 42 }, { query: '{__typename}', variables: [] }, { query: '{__typename}', operationName: 42 }]) {
    const result = await api.execute(envelope); assert.equal(result.statusCode, 400);
    assert.equal(result.body.errors![0].extensions!.code, 'BAD_REQUEST');
  }
  assert.equal(client.calls.geocode, 0);
});

test('GraphQL + real adapters + file-backed SQLite reuse forecasts after reopening', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'collinson-graphql-')); t.after(() => rm(directory, {recursive:true,force:true}));
  let calls = 0;
  const client = createOpenMeteoClient({ fetchImpl: async address => {
    calls++; const url = new URL(address);
    if (url.hostname === 'geocoding-api.open-meteo.com') return response(geocodingPayload());
    return response(forecastPayload(url.hostname === 'marine-api.open-meteo.com' ? 'marine' : 'weather'));
  } });
  const path = join(directory, 'test.sqlite'); let repository = new SqliteRepository(path);
  const makeApi = () => createGraphQLApi({ service: createRankingService({ repository, client, now: () => new Date('2026-12-13T05:00:00Z'), applicabilityFor: () => applicable }) });
  const first = await makeApi().execute(request); assert.equal(first.body.errors, undefined); assert.equal(calls, 3);
  await repository.close(); repository = new SqliteRepository(path); t.after(() => repository.close());
  const repeated = await makeApi().execute(request); assert.deepEqual(repeated, first); assert.equal(calls, 3);
});
