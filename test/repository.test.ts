import type { RankingRepository } from '../src/repositories/contract.js';
import type { Location } from '../src/types.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteRepository } from '../src/repositories/sqlite.js';
import { location, normalizedForecast } from './helpers/fixtures.js';

export function repositoryContract(name: string, factory: () => RankingRepository | Promise<RankingRepository>) {
  test(`${name}: missing records, atomic search/candidate persistence, snapshots, and replacement`, async t => {
    const repo = await factory(); t.after(() => repo.close());
    assert.equal(await repo.getSearch('missing'), null);
    assert.equal(await repo.getForecast(location.id, 'weather'), null);
    const search = { key: 'mumbai-IN', candidates: [location], fetchedAt: 100, expiresAt: 200 };
    await repo.putSearch(search);
    assert.deepEqual(await repo.getSearch(search.key), search);
    const snapshot = { ...normalizedForecast('weather'), locationId: location.id, configKey: 'v1', fetchedAt: 100, expiresAt: 200 };
    await repo.putForecast(snapshot);
    assert.deepEqual(await repo.getForecast(location.id, 'weather'), snapshot);
    await repo.putForecast({ ...snapshot, fetchedAt: 110, expiresAt: 210 });
    assert.equal((await repo.getForecast(location.id, 'weather'))!.fetchedAt, 110);
    assert.equal(await repo.getForecast(location.id, 'marine'), null);
    await repo.putSearch({ key: 'missing-IN', candidates: [], fetchedAt: 100, expiresAt: 110 });
    assert.deepEqual((await repo.getSearch('missing-IN'))!.candidates, []);
  });
}
repositoryContract('SQLite', () => new SqliteRepository(':memory:'));

test('SQLite data survives connection recreation and search writes roll back on failure', async t => {
  const dir = await mkdtemp(join(tmpdir(),'collinson-db-')); t.after(() => rm(dir,{recursive:true,force:true}));
  const path = join(dir,'test.sqlite');
  let repo = new SqliteRepository(path);
  const search = { key:'query',candidates:[location], fetchedAt:100, expiresAt:200 };
  await repo.putSearch(search);
  const snapshot = { ...normalizedForecast('weather'),locationId:location.id,configKey:'v1',fetchedAt:100,expiresAt:200 };
  await repo.putForecast(snapshot); await repo.close();
  repo = new SqliteRepository(path); t.after(() => repo.close());
  assert.deepEqual(await repo.getSearch('query'), search);
  assert.deepEqual(await repo.getForecast(location.id,'weather'), snapshot);
  await assert.rejects(repo.putSearch({ ...search,candidates:[{...location,name:'Changed'},{name:'No ID'} as Location] }), e => e instanceof Error && 'code' in e && e.code==='STORAGE_ERROR');
  assert.deepEqual(await repo.getSearch('query'), search);
});

test('closed SQLite connections return controlled storage errors', async () => {
  const repo = new SqliteRepository(':memory:'); await repo.close();
  await assert.rejects(repo.getSearch('query'), e => e instanceof Error && 'code' in e && e.code==='STORAGE_ERROR');
});
