import { copyFile } from 'node:fs/promises';

// tsc emits code; keep the SDL beside the compiled GraphQL adapter.
await copyFile(new URL('../../src/graphql/schema.graphql', import.meta.url), new URL('../src/graphql/schema.graphql', import.meta.url));
