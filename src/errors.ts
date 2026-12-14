import type { Issue } from './types.js';

export class ServiceError extends Error {
  code: string;
  retryAfterMs?: number;
  issues?: Issue[];
  constructor(code: string, message: string, options: ErrorOptions & { retryAfterMs?: number; issues?: Issue[] } = {}) {
    super(message, options);
    this.name = 'ServiceError';
    this.code = code;
    if (options.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs;
    if (options.issues) this.issues = options.issues;
  }
}
