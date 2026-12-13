import { readFileSync } from 'node:fs';
import { buildSchema, parse, validate, execute, GraphQLError } from 'graphql';
import { ServiceError } from '../errors.js';

const schema = buildSchema(readFileSync(new URL('./schema.graphql', import.meta.url), 'utf8'));
const messages = {
  BAD_USER_INPUT: 'Invalid location input.',
  UPSTREAM_UNAVAILABLE: 'Weather provider is unavailable.',
  UPSTREAM_INVALID_RESPONSE: 'Weather provider returned invalid data.',
  STORAGE_ERROR: 'Persistent storage is unavailable.',
  INTERNAL_SERVER_ERROR: 'Internal server error.',
};

function publicError(error) {
  const code = error instanceof ServiceError && Object.hasOwn(messages, error.code) ? error.code : 'INTERNAL_SERVER_ERROR';
  const extensions = { code };
  if (code === 'BAD_USER_INPUT' && Array.isArray(error.issues)) {
    extensions.issues = error.issues.map(({ field, message }) => ({ field, message }));
  }
  return new GraphQLError(messages[code], { extensions });
}

function requestError(message, code, locations) {
  return { message, ...(locations ? { locations } : {}), extensions: { code } };
}
const badRequest = message => ({ statusCode: 400, body: { errors: [requestError(message, 'BAD_REQUEST')] } });

/** Thin GraphQL boundary. All ranking, location, storage, and cache policy stays in the service. */
export function createGraphQLApi({ service }) {
  const rootValue = {
    async activityRankings({ input }) {
      try {
        const result = await service.rank(input);
        const sources = result.sources ? Object.fromEntries(Object.entries(result.sources).map(([name, source]) => [name, {
          ...source,
          fetchedAt: source.fetchedAt === undefined ? null : new Date(source.fetchedAt).toISOString(),
          expiresAt: source.expiresAt === undefined ? null : new Date(source.expiresAt).toISOString(),
        }])) : null;
        return { ...result, candidates: result.candidates ?? [], sources };
      } catch (error) { throw publicError(error); }
    },
  };

  return {
    async execute(envelope) {
      if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) return badRequest('Provide a GraphQL request object.');
      const { query, variables, operationName } = envelope;
      if (typeof query !== 'string' || !query.trim()) return badRequest('query must be a nonempty string.');
      if (variables != null && (typeof variables !== 'object' || Array.isArray(variables))) return badRequest('variables must be an object.');
      if (operationName != null && typeof operationName !== 'string') return badRequest('operationName must be a string.');

      let document;
      try { document = parse(query, { maxTokens: 10000 }); }
      catch (error) { return { statusCode: 400, body: { errors: [requestError(error.message, 'GRAPHQL_PARSE_FAILED', error.locations)] } }; }
      const validation = validate(schema, document);
      if (document.definitions.some(definition => definition.kind === 'OperationDefinition' && definition.operation !== 'query')) {
        validation.push(new GraphQLError('Only query operations are supported.'));
      }
      if (validation.length) {
        return { statusCode: 400, body: { errors: validation.map(error => requestError(error.message, 'GRAPHQL_VALIDATION_FAILED', error.locations)) } };
      }

      try {
        const result = await execute({ schema, document, rootValue, variableValues: variables, operationName });
        const executionStarted = Object.hasOwn(result, 'data');
        const body = { ...(executionStarted ? { data: result.data } : {}) };
        if (result.errors) {
          body.errors = result.errors.map(error => {
            if (!executionStarted) return requestError(error.message, 'BAD_USER_INPUT', error.locations);
            if (Object.hasOwn(messages, error.extensions?.code)) return error.toJSON();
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
