import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApi } from '../api';
import { NetworkError } from '../errors/index';
import { createRestClient } from '../rest/index';

/** A fetch that answers only by rejecting when its signal aborts. */
function hangingFetch() {
  return vi.fn(
    (_input: unknown, init?: { signal?: AbortSignal }) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
      }),
  );
}

const api = () =>
  createApi({
    rpcBaseUrl: 'http://rpc.test',
    adminRpcBaseUrl: 'http://admin.test',
    restBaseUrl: 'http://api.test',
  });

describe('request cancellation', () => {
  afterEach(() => vi.unstubAllGlobals());

  // Reproduces the gap: no read took a signal, so a search the user had
  // typed past or a page they had left kept its request running.
  it('cancels a REST read and rejects with the AbortError, not a network error', async () => {
    vi.stubGlobal('fetch', hangingFetch());
    const controller = new AbortController();

    const pending = api().getHealth({ signal: controller.signal });
    controller.abort();

    const err = await pending.catch((e: unknown) => e);
    expect((err as Error).name).toBe('AbortError');
    expect(err).not.toBeInstanceOf(NetworkError);
  });

  it('still reports its own timeout as a network error', async () => {
    vi.stubGlobal('fetch', hangingFetch());
    const rest = createRestClient({
      baseUrl: 'http://api.test',
      timeoutMs: 50,
    });
    const err = await rest.getHealth().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NetworkError);
  });

  it('hands the signal of an RPC read to the transport', async () => {
    const fetchMock = hangingFetch();
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();

    const pending = api().admin.searchUsers('ali', 10, {
      signal: controller.signal,
    });
    controller.abort();

    await expect(pending).rejects.toThrow();
    const init = fetchMock.mock.calls[0][1];
    expect(init?.signal?.aborted).toBe(true);
  });
});
