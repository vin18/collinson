import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { once } from 'node:events';
import { createGraphQLServer, closeGraphQLServer } from '../src/graphql/server.js';
import { createRankingService } from '../src/ranking-service.js';
import { SqliteRepository } from '../src/repositories/sqlite.js';
import { createOpenMeteoClient } from '../src/adapters/open-meteo.js';

let repository: SqliteRepository | undefined;
let server: Server | undefined;
try {
  const port = Number(process.env.PORT ?? 4000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be an integer between 0 and 65535.');
  const databasePath = process.env.DB_PATH ?? './data/rankings.sqlite';
  await mkdir(dirname(databasePath), { recursive: true });
  repository = new SqliteRepository(databasePath);
  const service = createRankingService({ repository, client: createOpenMeteoClient() });
  server = createGraphQLServer({ service, logger: record => console.log(JSON.stringify(record)) });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  console.log(`GraphQL listening at http://127.0.0.1:${(server.address() as AddressInfo).port}/graphql`);
  let closing = false;
  const shutdown = async () => {
    if (closing) return; closing = true;
    try {
      const { forced } = await closeGraphQLServer(server!);
      await repository!.close();
      console.log(JSON.stringify({ event: 'shutdown', forced }));
    } catch {
      console.error(JSON.stringify({ event: 'shutdown_failed' }));
      process.exitCode = 1;
    }
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
} catch (error) {
  if (server?.listening) await new Promise(resolve => server!.close(resolve));
  await repository?.close();
  console.error(`Startup failed: ${error instanceof Error ? ('code' in error ? error.code : error.message) : 'INTERNAL_ERROR'}`);
  process.exitCode = 1;
}
