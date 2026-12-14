import type { TestContext } from 'node:test';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createGraphQLServer } from '../src/graphql/server.js';
import { createRankingService } from '../src/ranking-service.js';
import { SqliteRepository } from '../src/repositories/sqlite.js';
import { fakeClient, input, applicable } from './helpers/fixtures.js';
import { rankingQuery } from './helpers/graphql-query.js';

async function setup(t: TestContext, options = {}) {
  const repository = new SqliteRepository(':memory:'); const client = fakeClient();
  const service = createRankingService({repository,client,now:()=>new Date('2026-12-13T05:00:00Z'),applicabilityFor:()=>applicable});
  const server = createGraphQLServer({service,...options});
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(async()=>{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));await repository.close();});
  return {url:`http://127.0.0.1:${(server.address() as AddressInfo).port}/graphql`,client};
}
const body = JSON.stringify({query:rankingQuery,variables:{input}});

test('HTTP POST executes real GraphQL over the application and SQLite',async t=>{
  const {url,client}=await setup(t);
  const result=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body});
  assert.equal(result.status,200);assert.match(result.headers.get('content-type')!,/application\/json/);
  assert.equal(result.headers.get('cache-control'),'no-store');
  const payload=await result.json();assert.equal(payload.errors,undefined);
  assert.equal(payload.data.activityRankings.ranking.days.length,7);
  assert.deepEqual(client.calls,{geocode:1,weather:1,marine:1});
});

test('HTTP rejects malformed JSON and invalid GraphQL without provider calls',async t=>{
  const {url,client}=await setup(t);
  for(const value of ['{bad',JSON.stringify({query:'{ unknownField }'}),JSON.stringify({query:rankingQuery,variables:{input:{city:'Mumbai'}}})]){
    const result=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:value});
    assert.equal(result.status,400);assert.ok((await result.json()).errors.length>0);
  }
  assert.equal(client.calls.geocode,0);
});

test('HTTP requires POST /graphql with JSON and bounds request bodies',async t=>{
  const {url,client}=await setup(t,{maxBodyBytes:100});
  const get=await fetch(url);assert.equal(get.status,405);assert.equal(get.headers.get('allow'),'POST');await get.arrayBuffer();
  const missing=await fetch(url.replace('/graphql','/missing'));assert.equal(missing.status,404);await missing.arrayBuffer();
  const content=await fetch(url,{method:'POST',headers:{'Content-Type':'text/plain'},body:'{}'});assert.equal(content.status,415);await content.arrayBuffer();
  const oversized=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body});assert.equal(oversized.status,413);await oversized.arrayBuffer();
  assert.equal(client.calls.geocode,0);
});
