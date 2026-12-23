import { describe, expect, it } from 'vitest';
import { ApiRequestError, NetworkError } from '@tropis/sdk';
import { shouldRetry } from '../tanstack/queryClient';

describe('shouldRetry', () => {
  // Reproduces the gap: every error was retried twice, so a 403 or a
  // validation error reached the user only after two pointless round trips.
  it('does not retry an answer that will not change', () => {
    expect(shouldRetry(0, new ApiRequestError(403))).toBe(false);
    expect(shouldRetry(0, new ApiRequestError(404))).toBe(false);
    expect(shouldRetry(0, new ApiRequestError(500))).toBe(false);
  });

  it('retries what can succeed on a second try, twice at most', () => {
    expect(shouldRetry(0, new ApiRequestError(503))).toBe(true);
    expect(shouldRetry(1, new ApiRequestError(429))).toBe(true);
    expect(shouldRetry(0, new NetworkError('offline'))).toBe(true);
    expect(shouldRetry(2, new NetworkError('offline'))).toBe(false);
  });
});
