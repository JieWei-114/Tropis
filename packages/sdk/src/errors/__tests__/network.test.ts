import { afterEach, describe, expect, it, vi } from 'vitest';
import { NetworkError, parseApiError } from '../index';
import { createRestClient } from '../../rest/index';

describe('network errors', () => {
  afterEach(() => vi.unstubAllGlobals());

  // Reproduces the gap: Safari and WKWebView reject fetch with "Load failed",
  // which the text match missed, so being offline in the iOS shell showed up
  // as INTERNAL and was not retried.
  it('treats a fetch that got no answer as a retryable network error, in any engine', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Load failed'))),
    );
    const rest = createRestClient({ baseUrl: 'http://api' });

    const err = await rest.getHealth().catch((e: unknown) => e);

    expect(err).toBeInstanceOf(NetworkError);
    expect(parseApiError(err)).toMatchObject({
      code: 'NETWORK_ERROR',
      isNetwork: true,
      retryable: true,
    });
  });

  it('still recognises a Safari network failure thrown outside the SDK', () => {
    expect(parseApiError(new TypeError('Load failed')).isNetwork).toBe(true);
  });

  it('leaves an ordinary error alone', () => {
    expect(parseApiError(new Error('boom'))).toMatchObject({
      code: 'INTERNAL',
      retryable: false,
    });
  });
});
