import { onlineManager } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError, NetworkError } from '@tropis/sdk';
import { queryClient, shouldRetry } from '../tanstack/queryClient';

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

describe('without a connection', () => {
  afterEach(() => onlineManager.setOnline(true));

  // Reproduces the gap: a call was held back until the connection returned,
  // so a form said "Saving…" without end, and the points someone had given up
  // giving were given later.
  it('sends a change at once, or not at all', async () => {
    onlineManager.setOnline(false);
    const send = vi.fn().mockRejectedValue(new NetworkError('offline'));
    const change = queryClient
      .getMutationCache()
      .build(queryClient, { mutationFn: send });
    await expect(change.execute(undefined)).rejects.toThrow('offline');
    expect(send).toHaveBeenCalledTimes(1);
  });
});
