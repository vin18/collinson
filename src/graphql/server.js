import { createServer } from 'node:http';
import { createGraphQLApi } from './api.js';

class RequestError extends Error {
  constructor(statusCode, code, message) { super(message); this.statusCode = statusCode; this.code = code; }
}

function readBody(request, maxBodyBytes) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0; let exceeded = false;
    request.on('data', chunk => {
      size += chunk.length;
      if (size > maxBodyBytes) {
        if (!exceeded) { exceeded = true; chunks.length = 0; reject(new RequestError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.')); }
      } else if (!exceeded) chunks.push(chunk);
    });
    request.on('end', () => { if (!exceeded) resolve(Buffer.concat(chunks).toString('utf8')); });
    request.on('error', () => reject(new RequestError(400, 'BAD_REQUEST', 'Could not read request body.')));
  });
}

/** Local JSON POST endpoint. The caller owns service/repository lifecycle. */
export function createGraphQLServer({ service, maxBodyBytes = 65536 }) {
  const api = createGraphQLApi({ service });
  return createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (request, response) => {
    const send = (statusCode, body) => {
      response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(body));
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
      const text = await readBody(request, maxBodyBytes);
      let envelope;
      try { envelope = JSON.parse(text); } catch { throw new RequestError(400, 'BAD_REQUEST', 'Request body must be valid JSON.'); }
      const { statusCode, body } = await api.execute(envelope);
      send(statusCode, body);
    } catch (error) {
      request.resume();
      if (error instanceof RequestError) send(error.statusCode, { errors: [{ message: error.message, extensions: { code: error.code } }] });
      else send(500, { errors: [{ message: 'Internal server error.', extensions: { code: 'INTERNAL_SERVER_ERROR' } }] });
    }
  });
}
