export class ServiceError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = 'ServiceError';
    this.code = code;
    if (options.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs;
    if (options.issues) this.issues = options.issues;
  }
}
