import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApi } from '../api';
import { clearToken, getToken } from '../auth/token';
import { NetworkError } from '../errors/index';

const api = () =>
  createApi({ rpcBaseUrl: 'http://rpc.test', restBaseUrl: 'http://api.test' });

describe('restoreSession', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    clearToken();
  });

  // Reproduces the gap: starting offline answered "no session", so the
  // console showed the login screen although the session was valid.
  it('rejects with a network error when the server cannot be reached', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    );
    await expect(api().restoreSession()).rejects.toBeInstanceOf(NetworkError);
  });

  it('treats a server error the same way: the session is unknown, not over', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(null, { status: 503 }))),
    );
    await expect(api().restoreSession()).rejects.toBeInstanceOf(NetworkError);
  });

  it('answers false only when the server refuses the session', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(null, { status: 401 }))),
    );
    await expect(api().restoreSession()).resolves.toBe(false);
  });

  it('answers true with the new access token in place', async () => {
    const exp = Math.floor(Date.now() / 1000) + 600;
    const fresh = `h.${btoa(JSON.stringify({ exp }))}.s`;
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(Response.json({ accessToken: fresh }, { status: 200 })),
      ),
    );
    await expect(api().restoreSession()).resolves.toBe(true);
    expect(getToken()).toBe(fresh);
  });
});
