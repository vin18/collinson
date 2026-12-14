import assert from 'node:assert/strict';
import type { FormattedExecutionResult } from 'graphql';
import type { Location, Ranking, Source } from '../../src/types.js';

type GraphQLLocation = Omit<Location, 'id'> & { id: string };
type GraphQLSource = { status: 'FRESH' | 'UNAVAILABLE'; fetchedAt: string | null; expiresAt: string | null; code: string | null };
type Result = { status: 'OK' | 'PARTIAL'; candidates: GraphQLLocation[]; location: GraphQLLocation; ranking: Ranking; sources: Record<Source, GraphQLSource> }
  | { status: 'NOT_FOUND' | 'AMBIGUOUS'; candidates: GraphQLLocation[]; location: null; ranking: null; sources: null };

/** Shape selected by rankingQuery; each test asserts the relevant returned values. */
export function rankingResult(body: FormattedExecutionResult): Result {
  assert.equal(body.errors, undefined);
  assert.ok(body.data && typeof body.data.activityRankings === 'object' && body.data.activityRankings !== null);
  return body.data.activityRankings as Result;
}
