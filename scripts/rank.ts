import { parseArgs } from 'node:util';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { SqliteRepository } from '../src/repositories/sqlite.js';
import { createOpenMeteoClient } from '../src/adapters/open-meteo.js';
import { createRankingService } from '../src/ranking-service.js';

let repository;
try {
  const { values } = parseArgs({ options: {
    city: { type: 'string' }, countryCode: { type: 'string' }, db: { type: 'string', default: './data/rankings.sqlite' },
  } });
  await mkdir(dirname(values.db), { recursive: true });
  repository = new SqliteRepository(values.db);
  const service = createRankingService({ repository, client: createOpenMeteoClient() });
  const result = await service.rank({ city: values.city, countryCode: values.countryCode });
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(JSON.stringify({ error: { code: error instanceof Error && 'code' in error ? error.code : 'INTERNAL_ERROR', message: error instanceof Error ? error.message : 'Unknown error' } }));
  process.exitCode = 1;
} finally { await repository?.close(); }
