import { describe, expect, it } from 'vitest';
import { ApiRequestError } from '@tropis/sdk';
import { errorMessage } from '../error';

describe('errorMessage', () => {
  it('adds the trace id to an unexpected error, so a report can be found', () => {
    const err = new ApiRequestError(500, undefined, 'abc123');
    expect(errorMessage(err)).toMatch(/\(trace abc123\)$/);
  });

  it('leaves an expected error as its own explanation', () => {
    const err = new ApiRequestError(404, undefined, 'abc123');
    expect(errorMessage(err)).not.toContain('abc123');
  });

  // Why every screen goes through it: a raw RPC error message reads like
  // "[unauthenticated] …".
  it('never shows the transport prefix of an RPC error', async () => {
    const { ConnectError, Code } = await import('@tropis/sdk');
    const err = new ConnectError('token expired', Code.Unauthenticated);
    expect(errorMessage(err)).not.toMatch(/^\[unauthenticated\]/);
  });
});
