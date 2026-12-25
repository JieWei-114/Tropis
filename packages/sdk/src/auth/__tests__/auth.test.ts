import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearLegacyTokens, createTokenStore } from '../token';
import { createRefresher } from '../refresh';
import {
  OAUTH_VERIFIER_KEY,
  beginPkce,
  codeChallenge,
  createCodeVerifier,
  takePkceVerifier,
} from '../pkce';
import { createApi } from '../../api';
import { NetworkError, SecureStoreError } from '../../errors/index';
import { lockManager } from '../../realtime/__tests__/lock-manager';
import { jwt, memoryStorage } from './storage';

// A client's own store, new for every test.
let tokens = createTokenStore();
const getToken = () => tokens.getToken();
const setToken = (token: string) => tokens.setToken(token);

beforeEach(() => {
  tokens = createTokenStore();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('token store', () => {
  it('keeps the access token in memory, never in Web Storage', () => {
    const local = memoryStorage();
    const session = memoryStorage();
    vi.stubGlobal('localStorage', local);
    vi.stubGlobal('sessionStorage', session);
    const token = jwt();

    setToken(token);

    expect(getToken()).toBe(token);
    expect(local.length).toBe(0);
    expect(session.length).toBe(0);
  });

  it('answers null for an expired token without dropping it', () => {
    const changes: Array<string | null> = [];
    tokens.onTokenChange((t) => changes.push(t));
    const expired = jwt(-10);
    setToken(expired);
    expect(getToken()).toBeNull();
    expect(changes).toEqual([expired]);
  });

  // Reproduces the gap: on a device whose clock ran ahead, a token that had
  // just arrived counted as expired, and so did the one after it.
  it.each([
    ['an hour ahead', 3600],
    ['an hour behind', -3600],
  ])('gives a token its full lifetime on a clock %s', (_name, offset) => {
    vi.useFakeTimers();
    try {
      const serverNow = Math.floor(Date.now() / 1000) - offset;
      const payload = btoa(
        JSON.stringify({ iat: serverNow, exp: serverNow + 900 }),
      );
      const token = `h.${payload}.s`;
      setToken(token);
      vi.advanceTimersByTime(899_000);
      expect(getToken()).toBe(token);
      vi.advanceTimersByTime(2_000);
      expect(getToken()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('notifies listeners on set and clear', () => {
    const changes: Array<string | null> = [];
    const off = tokens.onTokenChange((t) => changes.push(t));
    const token = jwt();
    setToken(token);
    tokens.clearToken();
    off();
    setToken(jwt());
    expect(changes).toEqual([token, null]);
  });

  it('removes tokens an older SDK left in localStorage', () => {
    const local = memoryStorage({
      token: 'old',
      refresh_token: 'old-rt',
      theme: 'dark',
    });
    vi.stubGlobal('localStorage', local);
    clearLegacyTokens();
    expect(local.getItem('token')).toBeNull();
    expect(local.getItem('refresh_token')).toBeNull();
    expect(local.getItem('theme')).toBe('dark');
  });
});

describe('cookie refresher', () => {
  it('posts with the cookie and the client header and no body, then stores the token', async () => {
    const token = jwt();
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ accessToken: token }), { status: 200 }),
      );

    await expect(
      createRefresher('http://api.test/', tokens, { fetchImpl })(),
    ).resolves.toBe(token);

    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://api.test/api/auth/refresh');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('include');
    expect(init.body).toBeUndefined();
    expect(init.headers).toMatchObject({ 'x-tropis-client': '1' });
    expect(getToken()).toBe(token);
  });

  it('gives up on a refresh that does not answer in time', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
    );
    const pending = createRefresher('http://api.test', tokens, {
      fetchImpl,
      timeoutMs: 1000,
    })();
    await vi.advanceTimersByTimeAsync(1000);
    await expect(pending).resolves.toBeNull();
    vi.useRealTimers();
  });

  it('treats 204 as no session', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    await expect(
      createRefresher('http://api.test', tokens, { fetchImpl })(),
    ).resolves.toBeNull();
    expect(getToken()).toBeNull();
  });

  it('shares one request between concurrent callers', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ accessToken: jwt() }), { status: 200 }),
    );
    const refresh = createRefresher('http://api.test', tokens, { fetchImpl });
    const [a, b] = await Promise.all([refresh(), refresh()]);
    expect(a).toBe(b);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  describe('beside other tabs', () => {
    const LOCK = 'tropis-auth-refresh:http://api.test/api/auth';
    let locks: ReturnType<typeof lockManager>;
    /** Another tab that has the lock, or is next to get it, for so long. */
    const otherTab = (ms: number) =>
      void locks
        .request(LOCK, {}, () => new Promise((r) => setTimeout(r, ms)))
        .catch(() => undefined);
    const refresh = () => {
      const fetchImpl = vi.fn(async () =>
        Response.json({ accessToken: jwt() }),
      );
      const done = createRefresher('http://api.test', tokens, { fetchImpl })();
      return { fetchImpl, done };
    };
    beforeEach(() => {
      vi.useFakeTimers();
      locks = lockManager();
      vi.stubGlobal('navigator', { locks });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('waits for each of them, however many are slow', async () => {
      otherTab(9_000);
      otherTab(9_000);
      const { fetchImpl, done } = refresh();
      await vi.advanceTimersByTimeAsync(17_900);
      expect(fetchImpl).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);
      await expect(done).resolves.toBe(getToken());
    });

    // Reproduces the gap: a tab the phone froze during its refresh kept the
    // lock, and no other tab got a new token until it woke.
    it('takes the lock from one that is frozen', async () => {
      otherTab(3_600_000);
      const { fetchImpl, done } = refresh();
      await vi.advanceTimersByTimeAsync(14_000);
      expect(fetchImpl).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      await expect(done).resolves.toBe(getToken());
    });
  });

  it('ends the session when the cookie is rejected', async () => {
    setToken(jwt());
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 401 }));
    await expect(
      createRefresher('http://api.test', tokens, { fetchImpl })(),
    ).resolves.toBeNull();
    expect(getToken()).toBeNull();
  });

  it('keeps the token on a network failure', async () => {
    const token = jwt();
    setToken(token);
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError('offline'));
    await expect(
      createRefresher('http://api.test', tokens, { fetchImpl })(),
    ).resolves.toBeNull();
    expect(getToken()).toBe(token);
  });
});

describe('PKCE', () => {
  beforeEach(() => {
    vi.stubGlobal('sessionStorage', memoryStorage());
  });

  it('creates a 43-character base64url verifier', () => {
    const v = createCodeVerifier();
    expect(v).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(createCodeVerifier()).not.toBe(v);
  });

  it('derives the S256 challenge', async () => {
    const v = createCodeVerifier();
    const expected = createHash('sha256').update(v).digest('base64url');
    await expect(codeChallenge(v)).resolves.toBe(expected);
  });

  it('stores the verifier for exactly one exchange', async () => {
    const challenge = await beginPkce();
    const verifier = sessionStorage.getItem(OAUTH_VERIFIER_KEY)!;
    await expect(codeChallenge(verifier)).resolves.toBe(challenge);
    expect(await takePkceVerifier()).toBe(verifier);
    expect(await takePkceVerifier()).toBeNull();
  });
});

describe('api session', () => {
  const api = () =>
    createApi({
      rpcBaseUrl: 'http://rpc.test',
      restBaseUrl: 'http://api.test',
      tenantId: 'acme',
    });

  it('restores the session from the refresh cookie and clears legacy tokens', async () => {
    const local = memoryStorage({ token: 'legacy', refresh_token: 'legacy' });
    vi.stubGlobal('localStorage', local);
    const token = jwt();
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ accessToken: token }), { status: 200 }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const a = api();
    await expect(a.restoreSession()).resolves.toBe(true);

    expect(a.session.getToken()).toBe(token);
    expect(local.length).toBe(0);
    expect(fetchMock.mock.calls[0][0]).toBe('http://api.test/api/auth/refresh');
  });

  // Reproduces the gap: the token was the module's, so a client made for one
  // user called with the token of another.
  it('keeps the token of each client to itself', async () => {
    const [a, b] = [api(), api()];
    const token = jwt();
    a.session.setToken(token);
    expect(a.session.getToken()).toBe(token);
    expect(b.session.getToken()).toBeNull();
  });

  it('reports no session when the cookie is missing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(null, { status: 401 })),
    );
    const a = api();
    await expect(a.restoreSession()).resolves.toBe(false);
    expect(a.session.getToken()).toBeNull();
  });

  it('logs in into memory and logs out everywhere', async () => {
    const token = jwt();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ accessToken: token }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const a = api();

    await a.login('a@b.co', 'password1');
    expect(a.session.getToken()).toBe(token);
    await a.logout();

    expect(a.session.getToken()).toBeNull();
    expect(fetchMock.mock.calls[1][0]).toBe('http://api.test/api/auth/logout');
    // A browser cancels the requests of a page being closed, except
    // keepalive ones; a cancelled one would leave the session valid.
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ keepalive: true });
  });

  // Reproduces the gap: the token was dropped when the answer arrived, by
  // then the one of whoever had signed in meanwhile, and so was the cookie.
  it('keeps a sign-in made while a slow logout is still under way', async () => {
    const [first, second] = [jwt(500), jwt(600)];
    let answerLogout = (_: Response) => {};
    const paths: string[] = [];
    vi.stubGlobal('fetch', (url: string) => {
      paths.push(url.split('/auth/')[1]);
      if (url.endsWith('/logout')) {
        return new Promise<Response>((resolve) => (answerLogout = resolve));
      }
      const accessToken = paths.length === 1 ? first : second;
      return Promise.resolve(Response.json({ accessToken }));
    });
    const a = api();
    await a.login('a@b.co', 'password1');

    const leaving = a.logout();
    await vi.waitFor(() => expect(a.session.getToken()).toBeNull());
    const signingIn = a.login('b@b.co', 'password1');
    await vi.waitFor(() => expect(paths).toHaveLength(2));
    expect(paths).toEqual(['login', 'logout']);
    answerLogout(new Response(null, { status: 204 }));
    await Promise.all([leaving, signingIn]);

    expect(a.session.getToken()).toBe(second);
  });

  // A logout is tried again until the server answers, and must not end the
  // session of somebody who is signing in at that moment.
  it('leaves a session alone that begins while a logout is tried again', async () => {
    let answerLogin = (_: Response) => {};
    const paths: string[] = [];
    vi.stubGlobal('fetch', (url: string) => {
      paths.push(url.split('/auth/')[1]);
      return new Promise<Response>((resolve) => (answerLogin = resolve));
    });
    const a = api();

    const signingIn = a.login('b@b.co', 'password1');
    await vi.waitFor(() => expect(paths).toEqual(['login']));
    const leaving = a.logout();
    const token = jwt();
    answerLogin(Response.json({ accessToken: token }));
    await Promise.all([signingIn, leaving]);

    expect(paths).toEqual(['login']);
    expect(a.session.getToken()).toBe(token);
  });

  it('is signed out here although the server could not be told, and says so', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('x')));
    const a = api();
    a.session.setToken(jwt());
    await expect(a.logout()).rejects.toBeInstanceOf(NetworkError);
    expect(a.session.getToken()).toBeNull();
  });

  it('does not come back from a refresh that was under way at the logout', async () => {
    let answerRefresh = (_: Response) => {};
    vi.stubGlobal('fetch', (url: string) =>
      url.endsWith('/refresh')
        ? new Promise<Response>((resolve) => (answerRefresh = resolve))
        : Promise.resolve(new Response(null, { status: 204 })),
    );
    const a = api();
    a.session.setToken(jwt());
    const refreshing = a.session.refresh();
    const leaving = a.logout();
    expect(a.session.getToken()).toBeNull();
    answerRefresh(Response.json({ accessToken: jwt(700) }));
    await Promise.all([refreshing, leaving]);
    expect(a.session.getToken()).toBeNull();
  });

  it('runs an OAuth sign-in with a verifier bound to its challenge', async () => {
    vi.stubGlobal('sessionStorage', memoryStorage());
    const token = jwt();
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ accessToken: token }), { status: 200 }),
      );
    vi.stubGlobal('fetch', fetchMock);
    const a = api();

    const url = new URL(await a.startOAuthSignIn('google'));
    expect(url.origin + url.pathname).toBe('http://api.test/api/auth/google');
    const challenge = url.searchParams.get('challenge')!;

    await a.completeOAuthSignIn('one-time');

    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string) as {
      code: string;
      verifier: string;
    };
    expect(body.code).toBe('one-time');
    expect(createHash('sha256').update(body.verifier).digest('base64url')).toBe(
      challenge,
    );
    expect(a.session.getToken()).toBe(token);
  });

  it('refuses a callback this tab did not start', async () => {
    vi.stubGlobal('sessionStorage', memoryStorage());
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(api().completeOAuthSignIn('planted')).rejects.toThrow(
      /not started in this browser tab/,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

function memoryStore(initial: string | null = null) {
  let value = initial;
  return {
    get value() {
      return value;
    },
    get: vi.fn(async () => value),
    set: vi.fn(async (token: string) => {
      value = token;
    }),
    clear: vi.fn(async () => {
      value = null;
    }),
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

describe('native refresher', () => {
  it('posts the stored token with the native header and no cookie, then rotates it', async () => {
    const token = jwt();
    const store = memoryStore('rt-1');
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(json({ accessToken: token, refreshToken: 'rt-2' }));
    const refresh = createRefresher('http://api.test/', tokens, {
      fetchImpl,
      store,
    });

    await expect(refresh()).resolves.toBe(token);

    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://api.test/api/auth/native/refresh');
    expect(init.credentials).toBe('omit');
    expect((init.headers as Record<string, string>)['x-tropis-client']).toBe(
      'native',
    );
    expect(JSON.parse(init.body as string)).toEqual({ refreshToken: 'rt-1' });
    expect(store.value).toBe('rt-2');
    expect(getToken()).toBe(token);
  });

  it('reports no session without calling the server when the store is empty', async () => {
    const fetchImpl = vi.fn();
    const refresh = createRefresher('http://api.test', tokens, {
      fetchImpl,
      store: memoryStore(),
    });
    await expect(refresh()).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([400, 401, 403])(
    'clears the stored token when the server refuses it (%i)',
    async (status) => {
      setToken(jwt());
      const store = memoryStore('rt-1');
      const refresh = createRefresher('http://api.test', tokens, {
        fetchImpl: vi.fn().mockResolvedValue(new Response(null, { status })),
        store,
      });
      await expect(refresh()).resolves.toBeNull();
      expect(store.clear).toHaveBeenCalled();
      expect(getToken()).toBeNull();
    },
  );

  it('keeps the stored token on a network failure or an outage', async () => {
    const store = memoryStore('rt-1');
    const refresh = createRefresher('http://api.test', tokens, {
      fetchImpl: vi
        .fn()
        .mockRejectedValueOnce(new TypeError('offline'))
        .mockResolvedValueOnce(new Response(null, { status: 503 })),
      store,
    });
    await expect(refresh()).resolves.toBeNull();
    await expect(refresh()).resolves.toBeNull();
    expect(store.value).toBe('rt-1');
    expect(store.clear).not.toHaveBeenCalled();
  });

  it('shares one rotation between concurrent callers', async () => {
    const store = memoryStore('rt-1');
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(json({ accessToken: jwt(), refreshToken: 'rt-2' }));
    const refresh = createRefresher('http://api.test', tokens, {
      fetchImpl,
      store,
    });
    await Promise.all([refresh(), refresh(), refresh()]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('ends the session when the rotated token cannot be stored', async () => {
    const store = memoryStore('rt-1');
    store.set.mockRejectedValue(new Error('keyring unavailable'));
    const refresh = createRefresher('http://api.test', tokens, {
      fetchImpl: vi
        .fn()
        .mockResolvedValue(json({ accessToken: jwt(), refreshToken: 'rt-2' })),
      store,
    });
    await expect(refresh()).resolves.toBeNull();
    expect(getToken()).toBeNull();
    expect(store.clear).toHaveBeenCalled();
  });

  it('ends the session when a native answer carries no refresh token', async () => {
    const store = memoryStore('rt-1');
    const refresh = createRefresher('http://api.test', tokens, {
      fetchImpl: vi.fn().mockResolvedValue(json({ accessToken: jwt() })),
      store,
    });
    await expect(refresh()).resolves.toBeNull();
    expect(store.value).toBeNull();
  });
});

describe('api native session', () => {
  const api = (store: ReturnType<typeof memoryStore>, redirect?: string) =>
    createApi({
      rpcBaseUrl: 'http://rpc.test',
      restBaseUrl: 'http://api.test',
      tenantId: 'acme',
      secureTokenStore: store,
      nativeOAuthRedirect: redirect,
    });

  it('logs in with the native header, keeps the refresh token in the store and logs out with it', async () => {
    const store = memoryStore();
    const token = jwt();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ accessToken: token, refreshToken: 'rt-1' }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const a = api(store);

    await a.login('a@b.co', 'password1');
    expect(store.value).toBe('rt-1');
    expect(a.session.getToken()).toBe(token);
    const [, loginInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(loginInit.credentials).toBe('omit');
    expect(
      (loginInit.headers as Record<string, string>)['x-tropis-client'],
    ).toBe('native');

    await a.logout();
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe('http://api.test/api/auth/native/logout');
    expect(JSON.parse(init.body as string)).toEqual({ refreshToken: 'rt-1' });
    expect((init.headers as Record<string, string>).Authorization).toBe(
      `Bearer ${token}`,
    );
    expect(store.value).toBeNull();
    expect(a.session.getToken()).toBeNull();
  });

  it('refuses a native login answer without a refresh token', async () => {
    const store = memoryStore();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(json({ accessToken: jwt() })),
    );
    const a = api(store);
    await expect(a.login('a@b.co', 'password1')).rejects.toThrow(/no token/);
    expect(a.session.getToken()).toBeNull();
  });

  it('restores the session from the secure store on launch', async () => {
    const store = memoryStore('rt-1');
    const token = jwt();
    const fetchMock = vi
      .fn()
      .mockResolvedValue(json({ accessToken: token, refreshToken: 'rt-2' }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(api(store).restoreSession()).resolves.toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'http://api.test/api/auth/native/refresh',
    );
    expect(store.value).toBe('rt-2');
  });

  // Reproduces the gap: a locked keychain read as "no token", and the token
  // in it was deleted.
  it('keeps a token it could not read, and does not call it signed out', async () => {
    const store = memoryStore('rt-1');
    store.get.mockRejectedValueOnce(new Error('keyring read failed'));
    vi.stubGlobal('fetch', async () =>
      json({ accessToken: jwt(), refreshToken: 'rt-2' }),
    );
    const a = api(store);

    await expect(a.restoreSession()).rejects.toBeInstanceOf(SecureStoreError);
    expect(store.clear).not.toHaveBeenCalled();
    await expect(a.restoreSession()).resolves.toBe(true);
  });

  it('starts OAuth with the native redirect and keeps the exchanged refresh token', async () => {
    vi.stubGlobal('sessionStorage', memoryStorage());
    const store = memoryStore();
    const fetchMock = vi
      .fn()
      .mockResolvedValue(json({ accessToken: jwt(), refreshToken: 'rt-o' }));
    vi.stubGlobal('fetch', fetchMock);
    const a = api(store);

    const url = new URL(await a.startOAuthSignIn('github'));
    expect(url.searchParams.get('redirect')).toBe('tropis://auth/callback');
    await a.completeOAuthSignIn('one-time');

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['x-tropis-client']).toBe(
      'native',
    );
    expect(store.value).toBe('rt-o');

    const custom = new URL(
      await api(memoryStore(), 'other://cb').startOAuthSignIn('google'),
    );
    expect(custom.searchParams.get('redirect')).toBe('other://cb');
  });

  it('a browser session never sends a redirect or the native header', async () => {
    vi.stubGlobal('sessionStorage', memoryStorage());
    const fetchMock = vi.fn().mockResolvedValue(json({ accessToken: jwt() }));
    vi.stubGlobal('fetch', fetchMock);
    const a = createApi({
      rpcBaseUrl: 'http://rpc.test',
      restBaseUrl: 'http://api.test',
    });
    const url = new URL(await a.startOAuthSignIn('google'));
    expect(url.searchParams.has('redirect')).toBe(false);
    await a.login('a@b.co', 'password1');
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.credentials).toBe('include');
    expect((init.headers as Record<string, string>)['x-tropis-client']).toBe(
      '1',
    );
  });
});
