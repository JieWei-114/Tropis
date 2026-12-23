import { AppError } from '../../kernel/errors/app-error';

/**
 * Raised (or used as a cause) by an adapter when its backing service
 * rejected the work itself, so sending it again gets the same answer: a
 * message too large for the broker, a schema the broker refuses.
 */
export class PermanentFailureError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PermanentFailureError';
  }
}

/**
 * A failure that retrying cannot fix: a PermanentFailureError, or an
 * AppError in the 4xx class other than a timeout or a rate limit (the input
 * itself is wrong). Job and workflow adapters stop retrying it and
 * dead-letter or fail at once.
 */
export function isPermanentFailure(err: unknown): boolean {
  if (err instanceof PermanentFailureError) return true;
  if (!(err instanceof AppError)) return false;
  const status = err.httpStatus;
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}
