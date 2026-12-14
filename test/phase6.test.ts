import { rankingResult } from './helpers/graphql-result.js';
import type { RequestLog } from '../src/graphql/server.js';
import type { FormattedExecutionResult } from 'graphql';
import type { TestContext } from 'node:test';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as serverModule from '../src/graphql/server.js';
import { createGraphQLApi } from '../src/graphql/api.js';
import { createRankingService } from '../src/ranking-service.js';
import { createOpenMeteoClient } from '../src/adapters/open-meteo.js';
import { SqliteRepository } from '../src/repositories/sqlite.js';
import { ServiceError } from '../src/errors.js';
import { input, location, applicable, fakeClient, HOUR, geocodingPayload, response, normalizedForecast } from './helpers/fixtures.js';
import { rankingQuery } from './helpers/graphql-query.js';
const query = { query: rankingQuery, variables: { input } };

function setup(t: TestContext, options = {}) {
  const repository = new SqliteRepository(':memory:'); t.after(() => repository.close());
  const client = fakeClient();
  let ms = Date.parse('2026-12-13T05:00:00Z');
  const now = () => new Date(ms);
  const service = createRankingService({ repository, client, now, applicabilityFor: () => applicable, ...options });
  return { repository, client, service, now, advance: (amount: number) => { ms += amount; }, set: (value: string) => { ms = Date.parse(value); } };
}
async function listen(t: TestContext, options: Parameters<typeof serverModule.createGraphQLServer>[0]) {
  const server = serverModule.createGraphQLServer(options);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); if (server.listening) await new Promise(resolve => server.close(resolve)); });
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/graphql` };
}

test('freshness is evaluated after asynchronous applicability work, not before', async t => {
  const state = setup(t);
  let calls = 0;
  const service = createRankingService({ repository: state.repository, client: state.client, now: state.now,
    applicabilityFor: async () => { if (++calls === 2) state.advance(HOUR); return applicable; } });
  await service.rank(input);
  const result = await service.rank(input);
  assert.ok('sources' in result);
  assert.equal(result.sources.weather.status, 'FRESH');
  assert.equal(result.sources.marine.status, 'FRESH');
  assert.ok(result.sources.weather.expiresAt > state.now().getTime());
  assert.ok(result.sources.marine.expiresAt > state.now().getTime());
  assert.equal(state.client.calls.weather, 2);
});

test('GraphQL flags incomplete weather as PARTIAL even if all applicability is unknown', async t => {
  const { repository, client, now } = setup(t);
  const original = client.forecast;
  client.forecast = async request => { const data = await original(request); if (request.source === 'marine') data.hourly.forEach(row => row.waveHeightM = null); return data; };
  const api = createGraphQLApi({ service: createRankingService({ repository, client, now }) });
  const result = rankingResult((await api.execute(query)).body);
  assert.equal(result.status, 'PARTIAL');
  assert.ok(result.ranking.days[0].activities.every(a => a.applicability === 'UNKNOWN'));
});

test('concurrent GraphQL failures coalesce, reject expired data, and recover after backoff', async t => {
  const state = setup(t); const api = createGraphQLApi({ service: state.service });
  await api.execute(query); state.advance(HOUR);
  const original = state.client.forecast;
  state.client.forecast = async ({ source }) => { state.client.calls[source]++; throw new ServiceError('UPSTREAM_UNAVAILABLE', 'private URL'); };
  const failures = await Promise.all(Array.from({ length: 8 }, () => api.execute(query)));
  assert.ok(failures.every(result => result.body.data!.activityRankings === null && result.body.errors![0].extensions!.code === 'UPSTREAM_UNAVAILABLE'));
  assert.equal(state.client.calls.weather, 2); assert.equal(state.client.calls.marine, 2);
  state.advance(30000); state.client.forecast = original;
  assert.equal(rankingResult((await api.execute(query)).body).status, 'OK');
  assert.equal(state.client.calls.weather, 3);
});

test('public GraphQL preserves local midnight, full-day windows, and DST date coverage', async t => {
  const state = setup(t);
  state.client.geocode = async () => [{ ...location, timeZone: 'America/New_York' }];
  state.client.forecast = async ({ source, dates }) => {
    state.client.calls[source]++;
    const hourly = dates.flatMap(date => Array.from({ length: 9 }, (_, i) => ({
      startTime: Date.parse(`${date}T${date === '2026-03-07' ? '14' : '13'}:00:00Z`) + i * HOUR,
      ...(source === 'weather' ? { temperatureC:20,precipitationMm:0,windKmh:10,snowDepthM:0.4 } : { waveHeightM:1 }),
    })));
    return { source, hourly, requestedDates: dates, grid: {latitude:40,longitude:-74} };
  };
  const api = createGraphQLApi({ service: state.service });
  state.set('2026-03-08T04:50:00Z'); // March 7, 23:50 local: still use the complete activity window.
  const first = rankingResult((await api.execute(query)).body);
  assert.ok(first.ranking);
  assert.equal(first.ranking.days[0].date, '2026-03-07');
  assert.ok(first.ranking.days.every(day => day.activities.every(a => a.status === 'SCORED')));
  state.set('2026-03-08T05:05:00Z'); // March 8, 00:05 local: refresh new final-day coverage before TTL.
  const second = rankingResult((await api.execute(query)).body);
  assert.ok(second.ranking);
  assert.equal(second.ranking.days[0].date, '2026-03-08');
  assert.equal(second.ranking.days[6].date, '2026-03-14');
  assert.equal(new Set(second.ranking.days.map(d => d.date)).size, 7);
  assert.ok(second.ranking.days.every(day => day.activities.every(a => a.status === 'SCORED')));
  assert.equal(state.client.calls.weather, 2);
});

test('GraphQL preserves controlled storage failure from a real closed repository', async t => {
  const state = setup(t); await state.repository.close();
  const result = await createGraphQLApi({ service: state.service }).execute(query);
  assert.equal(result.body.errors![0].extensions!.code, 'STORAGE_ERROR');
  assert.equal(result.body.data!.activityRankings, null);
  assert.equal(state.client.calls.geocode, 0);
});

test('non-success upstream responses cancel unused bodies to release connections', async () => {
  let cancelled = false;
  const client = createOpenMeteoClient({ fetchImpl: async () => new Response(new ReadableStream({ cancel() { cancelled = true; } }), { status: 503 }) });
  await assert.rejects(client.geocode(input), error => error instanceof Error && 'code' in error && error.code === 'UPSTREAM_UNAVAILABLE');
  assert.equal(cancelled, true);
});

test('invalid geocoding region metadata is rejected before persistence/GraphQL serialization', async () => {
  const client = createOpenMeteoClient({ fetchImpl: async () => response(geocodingPayload({ admin1: { unexpected: 'object' } })) });
  await assert.rejects(client.geocode(input), error => error instanceof Error && 'code' in error && error.code === 'UPSTREAM_INVALID_RESPONSE');
});

test('corrupt but valid JSON snapshot shapes are classified as storage errors', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'collinson-corrupt-')); t.after(() => rm(directory, {recursive:true,force:true}));
  const path = join(directory, 'test.sqlite'); const repo = new SqliteRepository(path); t.after(() => repo.close());
  await repo.putForecast({ ...normalizedForecast('weather'), locationId:location.id, configKey:'v1', fetchedAt:100, expiresAt:200 });
  const db = new DatabaseSync(path); db.prepare('UPDATE forecast_snapshots SET payload=?').run('{}'); db.close();
  await assert.rejects(repo.getForecast(location.id, 'weather'), error => error instanceof Error && 'code' in error && error.code === 'STORAGE_ERROR');
});

test('stalled request bodies have a bounded deadline and do not invoke the service', async t => {
  let calls = 0;
  const { url } = await listen(t, { service: { rank: async () => { calls++; throw new Error('Must not be called'); } }, bodyTimeoutMs: 40 });
  const result = await new Promise<{ status: number | undefined; body: FormattedExecutionResult }>((resolve, reject) => {
    const req = httpRequest(url, {method:'POST',headers:{'Content-Type':'application/json','Transfer-Encoding':'chunked'}}, res => {
      const chunks: Buffer[]=[]; res.on('data',c=>chunks.push(c)); res.on('end',()=>{clearTimeout(deadline);resolve({status:res.statusCode,body:JSON.parse(Buffer.concat(chunks).toString())});req.destroy();});
    });
    const deadline=setTimeout(()=>{req.destroy();reject(new Error('Request-body deadline not enforced'));},500);
    req.on('error',error=>{clearTimeout(deadline);reject(error);}); req.write('{');
  });
  assert.equal(result.status,408);assert.equal(result.body.errors![0].extensions!.code,'REQUEST_TIMEOUT');assert.equal(calls,0);
});

test('chunked oversized requests are rejected and later requests still succeed', async t => {
  const {url}=await listen(t,{service:{rank:async()=>({status:'NOT_FOUND',candidates:[]})},maxBodyBytes:100});
  const status=await new Promise((resolve,reject)=>{
    const req=httpRequest(url,{method:'POST',headers:{'Content-Type':'application/json','Transfer-Encoding':'chunked'}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});
    req.on('error',reject);req.write('x'.repeat(60));req.end('x'.repeat(60));
  });
  assert.equal(status,413);
  const normal=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({query:'{__typename}'})});
  assert.equal(normal.status,200);await normal.arrayBuffer();
});

test('operational logs include status/duration/codes but no query, city, or private errors', async t => {
  const records: RequestLog[]=[];
  const {url}=await listen(t,{service:{rank:async()=>{throw new ServiceError('STORAGE_ERROR','PRIVATE_DATABASE_PATH');}},logger:record=>records.push(record)});
  const result=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...query,variables:{input:{city:'PRIVATE_CITY',countryCode:'IN'}}})});
  await result.arrayBuffer();
  assert.equal(records.length,1);assert.equal(records[0].statusCode,200);
  assert.ok(records[0].durationMs>=0);assert.deepEqual(records[0].errorCodes,['STORAGE_ERROR']);
  assert.equal(JSON.stringify(records).includes('PRIVATE'),false);
});

test('graceful shutdown drains active GraphQL work before resolving', async t => {
  let release!: () => void, started!: () => void;
  const start=new Promise<void>(resolve=>started=resolve);
  const {server,url}=await listen(t,{service:{rank:()=>{started();return new Promise(resolve=>release=()=>resolve({status:'NOT_FOUND',candidates:[]}));}}});
  const pending=fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(query)});
  await start; t.after(()=>release());
  let closed=false;
  const closing=serverModule.closeGraphQLServer(server,{timeoutMs:500}).then(value=>{closed=true;return value;});
  await Promise.resolve();assert.equal(closed,false);release();
  const result=await pending;assert.equal(result.status,200);await result.arrayBuffer();
  assert.equal((await closing).forced,false);
});

test('shutdown has a hard bound for clients that never finish uploading', async t => {
  const {server,url}=await listen(t,{service:{rank:async()=>{throw new Error('Must not be called');}},bodyTimeoutMs:2000});
  const req=httpRequest(url,{method:'POST',headers:{'Content-Type':'application/json','Transfer-Encoding':'chunked'}});
  req.on('error',()=>{});t.after(()=>req.destroy());
  const seen=once(server,'request');req.write('{');await seen;
  const result=await serverModule.closeGraphQLServer(server,{timeoutMs:40});
  assert.equal(result.forced,true);assert.equal(server.listening,false);
});

test('client disconnect during upload does not break subsequent requests', async t => {
  const {server,url}=await listen(t,{service:{rank:async()=>({status:'NOT_FOUND',candidates:[]})}});
  const seen=once(server,'request');
  const req=httpRequest(url,{method:'POST',headers:{'Content-Type':'application/json','Transfer-Encoding':'chunked'}});
  req.on('error',()=>{});req.write('{');await seen;
  const closed=new Promise(resolve=>req.once('close',resolve));req.destroy();await closed;
  const result=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({query:'{__typename}'})});
  assert.equal(result.status,200);await result.arrayBuffer();
});
