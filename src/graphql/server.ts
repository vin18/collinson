import type { IncomingMessage, Server } from 'node:http';
import type { RankingService } from '../types.js';
import type { FormattedExecutionResult } from 'graphql';
import { createServer } from 'node:http';
import { createGraphQLApi } from './api.js';

export interface RequestLog { event: string; statusCode: number; durationMs: number; errorCodes: unknown[] }

class RequestError extends Error {
  statusCode: number;
  code: string;
  constructor(statusCode: number, code: string, message: string) { super(message); this.statusCode = statusCode; this.code = code; }
}

function readBody(request: IncomingMessage, maxBodyBytes: number, timeoutMs: number) {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = []; let size = 0; let done = false;
    const finish = (error: Error | null, value = '') => {
      if (done) return;
      done = true; clearTimeout(timer);
      request.off('data', onData); request.off('end', onEnd); request.off('aborted', onAborted);
      if (error) reject(error); else resolve(value);
    };
    const onData = (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBodyBytes) {
        chunks.length = 0;
        finish(new RequestError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.'));
      } else chunks.push(chunk);
    };
    const onEnd = () => finish(null, Buffer.concat(chunks).toString('utf8'));
    const onAborted = () => finish(new RequestError(400, 'BAD_REQUEST', 'Request was interrupted.'));
    const timer = setTimeout(() => finish(new RequestError(408, 'REQUEST_TIMEOUT', 'Request body timed out.')), timeoutMs);
    request.on('data', onData); request.once('end', onEnd); request.once('aborted', onAborted);
    // Keep this one-shot listener until close even after timeout: a late abort is not unhandled.
    request.once('error', () => finish(new RequestError(400, 'BAD_REQUEST', 'Could not read request body.')));
  });
}

/** Local JSON POST endpoint. The caller owns service/repository lifecycle. */
export function createGraphQLServer({ service, maxBodyBytes = 65536, bodyTimeoutMs = 10000, logger = () => {} }: { service: RankingService; maxBodyBytes?: number; bodyTimeoutMs?: number; logger?: (record: RequestLog) => void }) {
  const api = createGraphQLApi({ service });
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (request, response) => {
    const started = Date.now();
    const send = (statusCode: number, body: FormattedExecutionResult) => {
      if (response.destroyed || response.writableEnded) return;
      if (!server.listening) response.setHeader('Connection', 'close');
      response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(body));
      // Only operational metadata: no query, variables, user input, stack, or provider message.
      try { logger({ event: 'graphql_request', statusCode, durationMs: Date.now() - started,
        errorCodes: (body.errors ?? []).map(error => error.extensions?.code) }); } catch { /* Logging cannot change an API result. */ }
    };
    try {
      if (request.url?.split('?')[0] !== '/graphql') throw new RequestError(404, 'NOT_FOUND', 'Endpoint not found.');
      if (request.method !== 'POST') {
        response.setHeader('Allow', 'POST');
        throw new RequestError(405, 'METHOD_NOT_ALLOWED', 'Use POST /graphql.');
      }
      if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        throw new RequestError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Use application/json.');
      }
      if (Number(request.headers['content-length']) > maxBodyBytes) throw new RequestError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
      const text = await readBody(request, maxBodyBytes, bodyTimeoutMs);
      let envelope;
      try { envelope = JSON.parse(text); } catch { throw new RequestError(400, 'BAD_REQUEST', 'Request body must be valid JSON.'); }
      const { statusCode, body } = await api.execute(envelope);
      send(statusCode, body);
    } catch (error) {
      request.resume();
      if (error instanceof RequestError) {
        if ([408, 413].includes(error.statusCode) && !response.destroyed) response.setHeader('Connection', 'close');
        send(error.statusCode, { errors: [{ message: error.message, extensions: { code: error.code } }] });
      } else send(500, { errors: [{ message: 'Internal server error.', extensions: { code: 'INTERNAL_SERVER_ERROR' } }] });
    }
  });
  return server;
}

/** Stop accepting requests, drain normal work, and bound stuck client connections. */
export function closeGraphQLServer(server: Server, { timeoutMs = 15000 } = {}) {
  if (!server.listening) return Promise.resolve({ forced: false });
  return new Promise<{ forced: boolean }>((resolve, reject) => {
    let forced = false;
    const timer = setTimeout(() => { forced = true; server.closeAllConnections(); }, timeoutMs);
    server.close(error => {
      clearTimeout(timer);
      if (error) reject(error); else resolve({ forced });
    });
  });
}
