import type { HourlyRow } from '../src/types.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOpenMeteoClient } from '../src/adapters/open-meteo.js';
import { SqliteRepository } from '../src/repositories/sqlite.js';
import { createRankingService } from '../src/ranking-service.js';
import { input, location, applicable, HOUR, geocodingPayload, forecastPayload, response, fakeClient } from './helpers/fixtures.js';

function fixtureFetch() {
  const state: { calls: string[]; malformed: boolean; fetch: (address: URL) => Promise<Response> }={calls:[],malformed:false,fetch:async()=>{throw new Error('Not initialized');}};
  state.fetch=async address=>{
    const url=new URL(address); state.calls.push(url.hostname);
    if(url.hostname==='geocoding-api.open-meteo.com')return response(geocodingPayload());
    const source=url.hostname==='marine-api.open-meteo.com'?'marine':'weather';
    const payload=forecastPayload(source);
    if(state.malformed)payload.hourly_units.time='iso8601';
    return response(payload);
  };
  return state;
}

test('complete adapter/service flow persists to disk and reuses it after reopening',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'collinson-integration-')); t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'forecast.sqlite'); const network=fixtureFetch();
  const client=createOpenMeteoClient({fetchImpl:network.fetch}); const now=()=>new Date('2026-12-13T05:00:00Z');
  let repository=new SqliteRepository(path);
  let service=createRankingService({repository,client,now,applicabilityFor:()=>applicable});
  const result=await service.rank(input);
  assert.equal(result.status,'OK');
  assert.ok(result.ranking.days.every(day=>day.activities.every(a=>a.score!==null)));
  assert.equal(result.ranking.days[0].metrics.totalPrecipitationMm,0);
  assert.equal(network.calls.length,3);
  await repository.close(); repository=new SqliteRepository(path); t.after(()=>repository.close());
  service=createRankingService({repository,client,now,applicabilityFor:()=>applicable});
  assert.deepEqual(await service.rank(input),result);
  assert.equal(network.calls.length,3);
});

test('malformed refresh preserves previous snapshots but never serves them after expiry',async t=>{
  const repository=new SqliteRepository(':memory:');t.after(()=>repository.close());
  const network=fixtureFetch();let ms=Date.parse('2026-12-13T05:00:00Z');
  const service=createRankingService({repository,client:createOpenMeteoClient({fetchImpl:network.fetch}),now:()=>new Date(ms)});
  await service.rank(input);
  const before=await repository.getForecast(location.id,'weather');
  ms+=HOUR;network.malformed=true;
  await assert.rejects(service.rank(input),e => e instanceof Error && 'code' in e && e.code==='UPSTREAM_UNAVAILABLE');
  assert.deepEqual(await repository.getForecast(location.id,'weather'),before);
});

test('successful search expires after seven days and outages do not reuse expired location results',async t=>{
  const repository=new SqliteRepository(':memory:');t.after(()=>repository.close());
  const client=fakeClient();let ms=Date.parse('2026-12-13T05:00:00Z');
  const service=createRankingService({repository,client,now:()=>new Date(ms)});
  await service.rank(input);ms+=7*24*HOUR;
  client.geocode=async()=>{throw Object.assign(new Error('offline'),{code:'UPSTREAM_UNAVAILABLE'});};
  await assert.rejects(service.rank(input),e => e instanceof Error && 'code' in e && e.code==='UPSTREAM_UNAVAILABLE');
});

test('a truncated but valid forecast is cached with known gaps until expiry',async t=>{
  const repository=new SqliteRepository(':memory:');t.after(()=>repository.close());
  const network=fixtureFetch(); const original=network.fetch;
  network.fetch=async address=>{
    const url=new URL(address);
    if(url.hostname==='geocoding-api.open-meteo.com')return original(address);
    network.calls.push(url.hostname);
    return response(forecastPayload(url.hostname==='marine-api.open-meteo.com'?'marine':'weather',{count:24}));
  };
  const service=createRankingService({repository,client:createOpenMeteoClient({fetchImpl:network.fetch}),now:()=>new Date('2026-12-13T05:00:00Z'),applicabilityFor:()=>applicable});
  const result=await service.rank(input);await service.rank(input);
  assert.equal(result.status,'PARTIAL');assert.equal(network.calls.length,3);
  assert.ok(result.ranking.days[6].activities.every(a=>a.status==='DATA_UNAVAILABLE'));
});

test('Retry-After extends failure backoff beyond the default thirty seconds',async t=>{
  const repository=new SqliteRepository(':memory:');t.after(()=>repository.close());
  const client=fakeClient();let ms=Date.parse('2026-12-13T05:00:00Z');
  client.forecast=async({source})=>{client.calls[source]++;throw Object.assign(new Error('rate limited'),{code:'UPSTREAM_UNAVAILABLE',retryAfterMs:120000});};
  const service=createRankingService({repository,client,now:()=>new Date(ms)});
  await assert.rejects(service.rank(input));ms+=30000;await assert.rejects(service.rank(input));
  assert.equal(client.calls.weather,1);ms+=90000;await assert.rejects(service.rank(input));assert.equal(client.calls.weather,2);
});

test('snapshot expiring while another source is fetched is not returned as fresh',async t=>{
  const repository=new SqliteRepository(':memory:');t.after(()=>repository.close());
  const client=fakeClient();let ms=Date.parse('2026-12-13T05:00:00Z');
  const service=createRankingService({repository,client,now:()=>new Date(ms)});
  await service.rank(input);ms+=HOUR-1;
  const marine=await repository.getForecast(location.id,'marine');
  assert.ok(marine);
  await repository.putForecast({...marine,expiresAt:ms});
  const original=client.forecast;
  client.forecast=async request=>{ms+=2;return original(request);};
  await assert.rejects(service.rank(input),e => e instanceof Error && 'code' in e && e.code==='UPSTREAM_UNAVAILABLE');
});

test('all-null weather cannot be reported as a usable forecast, even when applicability is unknown',async t=>{
  const repository=new SqliteRepository(':memory:');t.after(()=>repository.close());
  const client=fakeClient();const original=client.forecast;
  client.forecast=async request=>{
    const snapshot=await original(request);
    for(const row of snapshot.hourly)for(const field of Object.keys(row))if(field!=='startTime')row[field as Exclude<keyof HourlyRow, 'startTime'>]=null;
    return snapshot;
  };
  const service=createRankingService({repository,client,now:()=>new Date('2026-12-13T05:00:00Z')});
  await assert.rejects(service.rank(input),e => e instanceof Error && 'code' in e && e.code==='UPSTREAM_UNAVAILABLE');
});
