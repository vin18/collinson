import type { RankingService, Issue } from '../types.js';
import type { GraphQLFormattedError, SourceLocation, FormattedExecutionResult } from 'graphql';
import { readFileSync } from 'node:fs';
import { buildSchema, parse, validate, execute, GraphQLError } from 'graphql';
import { ServiceError } from '../errors.js';

export interface ApiResponse { statusCode: number; body: FormattedExecutionResult }

const schema = buildSchema(readFileSync(new URL('./schema.graphql', import.meta.url), 'utf8'));
const messages: Record<string, string> = {
  BAD_USER_INPUT: 'Invalid location input.',
  UPSTREAM_UNAVAILABLE: 'Weather provider is unavailable.',
  UPSTREAM_INVALID_RESPONSE: 'Weather provider returned invalid data.',
  STORAGE_ERROR: 'Persistent storage is unavailable.',
  INTERNAL_SERVER_ERROR: 'Internal server error.',
};

function publicError(error: unknown) {
  const code = error instanceof ServiceError && Object.hasOwn(messages, error.code) ? error.code : 'INTERNAL_SERVER_ERROR';
  const extensions: { code: string; issues?: Issue[] } = { code };
  if (code === 'BAD_USER_INPUT' && error instanceof ServiceError && Array.isArray(error.issues)) {
    extensions.issues = error.issues.map(({ field, message }) => ({ field, message }));
  }
  return new GraphQLError(messages[code], { extensions });
}

function requestError(message: string, code: string, locations?: readonly SourceLocation[]): GraphQLFormattedError {
  return { message, ...(locations ? { locations } : {}), extensions: { code } };
}
const badRequest = (message: string): ApiResponse => ({ statusCode: 400, body: { errors: [requestError(message, 'BAD_REQUEST')] } });

/** Thin GraphQL boundary. All ranking, location, storage, and cache policy stays in the service. */
export function createGraphQLApi({ service }: { service: RankingService }) {
  const rootValue = {
    async activityRankings({ input }: { input: unknown }) {
      try {
        const result = await service.rank(input);
        const sources = 'sources' in result ? Object.fromEntries(Object.entries(result.sources).map(([name, source]) => [name, {
          ...source,
          fetchedAt: source.status !== 'FRESH' ? null : new Date(source.fetchedAt).toISOString(),
          expiresAt: source.status !== 'FRESH' ? null : new Date(source.expiresAt).toISOString(),
        }])) : null;
        return { ...result, candidates: 'candidates' in result ? result.candidates : [], sources };
      } catch (error) { throw publicError(error); }
    },
  };

  return {
    async execute(envelope: unknown): Promise<ApiResponse> {
      if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) return badRequest('Provide a GraphQL request object.');
      const { query, variables, operationName } = envelope as Record<string, unknown>;
      if (typeof query !== 'string' || !query.trim()) return badRequest('query must be a nonempty string.');
      if (variables != null && (typeof variables !== 'object' || Array.isArray(variables))) return badRequest('variables must be an object.');
      if (operationName != null && typeof operationName !== 'string') return badRequest('operationName must be a string.');

      let document;
      try { document = parse(query, { maxTokens: 10000 }); }
      catch (error) { if (!(error instanceof GraphQLError)) throw error; return { statusCode: 400, body: { errors: [requestError(error.message, 'GRAPHQL_PARSE_FAILED', error.locations)] } }; }
      const validation = [...validate(schema, document)];
      if (document.definitions.some(definition => definition.kind === 'OperationDefinition' && definition.operation !== 'query')) {
        validation.push(new GraphQLError('Only query operations are supported.'));
      }
      if (validation.length) {
        return { statusCode: 400, body: { errors: validation.map(error => requestError(error.message, 'GRAPHQL_VALIDATION_FAILED', error.locations)) } };
      }

      try {
        const result = await execute({ schema, document, rootValue, variableValues: variables as Record<string, unknown> | undefined, operationName });
        const executionStarted = Object.hasOwn(result, 'data');
        const body: FormattedExecutionResult = { ...(executionStarted ? { data: result.data } : {}) };
        if (result.errors) {
          body.errors = result.errors.map(error => {
            if (!executionStarted) return requestError(error.message, 'BAD_USER_INPUT', error.locations);
            if (typeof error.extensions?.code === 'string' && Object.hasOwn(messages, error.extensions.code)) return error.toJSON();
            return { ...requestError(messages.INTERNAL_SERVER_ERROR, 'INTERNAL_SERVER_ERROR', error.locations), ...(error.path ? { path: error.path } : {}) };
          });
        }
        return { statusCode: executionStarted ? 200 : 400, body };
      } catch {
        return { statusCode: 500, body: { errors: [requestError(messages.INTERNAL_SERVER_ERROR, 'INTERNAL_SERVER_ERROR')] } };
      }
    },
  };
}
