import type { RankingRepository } from '../src/repositories/contract.js';
import type { SearchSnapshot, ForecastSnapshot } from '../src/types.js';
import type { TestContext } from 'node:test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRankingService } from '../src/ranking-service.js';
import { SqliteRepository } from '../src/repositories/sqlite.js';
import { input, location, fakeClient, applicable, HOUR, normalizedForecast } from './helpers/fixtures.js';

function setup(t: TestContext, options = {}) {
  let time = Date.parse('2026-12-13T05:00:00Z');
  const repository = new SqliteRepository(':memory:'); t.after(()=>repository.close());
  const client = fakeClient();
  const now = () => new Date(time);
  const service = createRankingService({ repository, client, now, applicabilityFor: () => applicable, ...options });
  return { repository,client,service,now,advance: (ms: number) => {time+=ms;},setTime:(value: string)=>{time=Date.parse(value);} };
}
const unavailable = () => Object.assign(new Error('Unavailable'),{code:'UPSTREAM_UNAVAILABLE'});

test('cold request persists; fresh repeat and reconstructed service reuse snapshots without provider calls', async t => {
  const {repository,client,service,now} = setup(t);
  const first = await service.rank(input);
  assert.equal(first.status,'OK'); assert.equal(first.ranking.days.length,7);
  assert.equal(first.ranking.days[0].activities[0].score,3);
  await service.rank({city:' mumbai ',countryCode:'in'});
  const restarted = createRankingService({repository,client,now,applicabilityFor:()=>applicable});
  await restarted.rank(input);
  assert.deepEqual(client.calls,{geocode:1,weather:1,marine:1});
  assert.equal(first.sources.weather.status, 'FRESH');
  assert.equal(first.sources.weather.expiresAt-first.sources.weather.fetchedAt,HOUR);
});

test('forecast expiry is exact: reusable just before one hour, refreshed at one hour', async t => {
  const {client,service,advance} = setup(t);
  await service.rank(input); advance(HOUR-1); await service.rank(input);
  assert.equal(client.calls.weather,1);
  advance(1); await service.rank(input);
  assert.deepEqual(client.calls,{geocode:1,weather:2,marine:2});
});

test('expired weather is never returned after refresh failure; backoff avoids hammering and later recovers', async t => {
  const {client,service,advance} = setup(t);
  await service.rank(input); advance(HOUR);
  const original = client.forecast;
  client.forecast=async ({source})=>{client.calls[source]++; throw unavailable();};
  await assert.rejects(service.rank(input),e => e instanceof Error && 'code' in e && e.code==='UPSTREAM_UNAVAILABLE');
  await assert.rejects(service.rank(input),e => e instanceof Error && 'code' in e && e.code==='UPSTREAM_UNAVAILABLE');
  assert.deepEqual(client.calls,{geocode:1,weather:2,marine:2});
  advance(30000); client.forecast=original; await service.rank(input);
  assert.equal(client.calls.weather,3);
});

test('expired marine failure yields partial fresh land results, never stale wave scores', async t => {
  const {client,service,advance} = setup(t);
  await service.rank(input); advance(HOUR);
  const original=client.forecast;
  client.forecast=async request=>{if(request.source==='marine'){client.calls.marine++;throw unavailable();} return original(request);};
  const result=await service.rank(input);
  assert.equal(result.status,'PARTIAL');
  assert.equal(result.sources.marine.status,'UNAVAILABLE');
  assert.equal(result.ranking.days[0].activities.find(a=>a.activity==='SURFING')!.status,'DATA_UNAVAILABLE');
  assert.equal(result.ranking.days[0].activities.find(a=>a.activity==='OUTDOOR_SIGHTSEEING')!.score,3);
});

test('date rollover refreshes coverage despite remaining TTL; missing measurements do not cause repeat fetches', async t => {
  const {client,service,setTime} = setup(t);
  setTime('2026-12-13T18:20:00Z'); // 23:50 in Mumbai
  await service.rank(input); setTime('2026-12-13T18:35:00Z');
  const result=await service.rank(input); assert.ok('ranking' in result); assert.equal(result.ranking.days[0].date,'2026-12-14');
  assert.equal(client.calls.weather,2);
  const original=client.forecast;
  client.forecast=async request=>{const snapshot=await original(request); if(request.source==='marine') snapshot.hourly.forEach(row=>row.waveHeightM=null); return snapshot;};
  setTime('2026-12-13T20:00:00Z');
  const partial=await service.rank(input); await service.rank(input); assert.ok('ranking' in partial);
  assert.equal(partial.ranking.days[0].activities.find(a=>a.activity==='SURFING')!.score,null);
  assert.equal(client.calls.marine,3);
});

test('configuration version and changed coordinates invalidate snapshots; changing scoring evidence does not', async t => {
  const {repository,client,service,now} = setup(t);
  await service.rank(input);
  const differentEvidence=createRankingService({repository,client,now}); await differentEvidence.rank(input);
  assert.equal(client.calls.weather,1);
  const newVersion=createRankingService({repository,client:{...client,version:'test-v2'},now}); await newVersion.rank(input);
  assert.equal(client.calls.weather,2);
  const alternate={...client,version:'test-v2',geocode:async()=>[{...location,latitude:20}]};
  const changed=createRankingService({repository,client:alternate,now}); await changed.rank({city:'Bombay',countryCode:'IN'});
  assert.equal(client.calls.weather,3);
});

test('simultaneous cold requests share one geocoding and one fetch per source', async t => {
  const {client,service}=setup(t);
  const results=await Promise.all(Array.from({length:10},()=>service.rank(input)));
  assert.ok(results.every(result=>result.status==='OK'));
  assert.deepEqual(client.calls,{geocode:1,weather:1,marine:1});
});

test('not-found uses a short negative TTL; ambiguity returns candidates without weather requests', async t => {
  const {client,service,advance}=setup(t);
  client.geocode=async()=>{client.calls.geocode++;return [];};
  assert.equal((await service.rank(input)).status,'NOT_FOUND');
  await service.rank(input); assert.equal(client.calls.geocode,1);
  advance(10*60*1000); await service.rank(input); assert.equal(client.calls.geocode,2);
  client.geocode=async()=>{client.calls.geocode++;return [location,{...location,id:2}];};
  const ambiguous=await service.rank({city:'Other',countryCode:'IN'});
  assert.equal(ambiguous.status,'AMBIGUOUS'); assert.equal(ambiguous.candidates.length,2);
  assert.equal(client.calls.weather,0);
});

test('invalid inputs stop before I/O; geocoding outage is not negative-cached', async t => {
  const {client,service,advance}=setup(t);
  await assert.rejects(service.rank({city:'Mumbai'}),e => e instanceof Error && 'code' in e && e.code==='BAD_USER_INPUT');
  assert.equal(client.calls.geocode,0);
  client.geocode=async()=>{client.calls.geocode++;throw unavailable();};
  await assert.rejects(service.rank(input),e => e instanceof Error && 'code' in e && e.code==='UPSTREAM_UNAVAILABLE');
  advance(30000);
  client.geocode=async()=>{client.calls.geocode++;return [location];};
  assert.equal((await service.rank(input)).status,'OK');
});

test('storage reads/writes fail explicitly even when an upstream fetch succeeded', async t => {
  const {repository,client,now}=setup(t);
  const badRepository={close:async()=>{},putSearch:repository.putSearch.bind(repository),getForecast:repository.getForecast.bind(repository),putForecast:repository.putForecast.bind(repository),getSearch:()=>{throw new Error('disk');}};
  await assert.rejects(createRankingService({repository:badRepository,client,now}).rank(input),e => e instanceof Error && 'code' in e && e.code==='STORAGE_ERROR');
  const broken={ close:async()=>{}, getSearch:repository.getSearch.bind(repository), putSearch:repository.putSearch.bind(repository),getForecast:repository.getForecast.bind(repository),putForecast:async()=>{throw new Error('disk full');} };
  await assert.rejects(createRankingService({repository:broken,client,now}).rank(input),e => e instanceof Error && 'code' in e && e.code==='STORAGE_ERROR');
});

test('the service works with an async in-memory repository, proving no SQLite dependency in policy logic', async () => {
  const searches=new Map<string, SearchSnapshot>(),forecasts=new Map<string, ForecastSnapshot>();
  const repository: RankingRepository={async close(){},async getSearch(key){return searches.get(key)??null;}, async putSearch(value){searches.set(value.key,structuredClone(value));}, async getForecast(id,source){return forecasts.get(`${id}:${source}`)??null;}, async putForecast(value){forecasts.set(`${value.locationId}:${value.source}`,structuredClone(value));}};
  const service=createRankingService({repository,client:fakeClient(),now:()=>new Date('2026-12-13T05:00:00Z')});
  const result=await service.rank(input);
  assert.equal(result.status,'OK');
  assert.ok(result.ranking.days[0].activities.every(a=>a.applicability==='UNKNOWN'));
});
