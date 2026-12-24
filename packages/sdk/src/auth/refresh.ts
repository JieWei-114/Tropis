/**
 * Access-token refresh, in one of two session modes:
 *   - cookie (browser): the refresh token lives in the httpOnly `tropis_rt`
 *     cookie, scoped to /api/auth, which script cannot read; a refresh is a
 *     bodyless POST /api/auth/refresh with credentials, and the server
 *     rotates the cookie and answers with a new access token.
 *   - native (a SecureTokenStore is given): the shell keeps the refresh
 *     token in OS secure storage and posts it to /api/auth/native/refresh
 *     with `x-tropis-client: native`; the rotated token replaces it.
 *
 * Single-flight: concurrent 401s in one tab share one refresh, and the Web
 * Locks API serialises refreshes across tabs, so two tabs never present the
 * same rotating cookie at once.
 */

import {
  CLIENT_HEADER_VALUE,
  HEADERS,
  NATIVE_CLIENT_HEADER_VALUE,
} from '@tropis/shared';
import { clientFetch, type ClientIdentity } from '../client-version';
import type { TokenStore } from './token';
import type { SecureTokenStore } from './session-store';
import { resolveTraceparent, type TraceparentProvider } from '../trace/index';

/** Resolves to the new access token, or null when there is none to use. */
export type Refresher = () => Promise<string | null>;

/**
 * Why a refresh ended as it did. `unreachable` (no answer, a timeout or a
 * 5xx) says nothing about the session, which may well still be valid; only
 * `ended` means the server refused it.
 */
export type RefreshOutcome =
  | { status: 'refreshed'; token: string }
  | { status: 'ended' }
  | { status: 'unreachable' };

/** The single-flight refresher, which can also say why it has no token. */
export interface SessionRefresher extends Refresher {
  outcome(): Promise<RefreshOutcome>;
}

/** What the client itself holds; others are given a SessionRefresher. */
export interface OwnRefresher extends SessionRefresher {
  /**
   * Ends the session with `revoke`, never beside a refresh: one in flight ends
   * first, or its new tokens would outlive the sign-out. `revoke` is given the
   * access token it brought, if any. Whoever asks for a token meanwhile hears
   * that the session ended. Rejects as `revoke` does, with the session over
   * here all the same.
   */
  signOut(revoke: (renewed: string | null) => Promise<void>): Promise<void>;
}

export interface RefresherOptions {
  fetchImpl?: typeof fetch;
  traceparent?: TraceparentProvider;
  /** Abort a refresh not fully read by then, so the cross-tab lock is released. */
  timeoutMs?: number;
  /** Native session mode: the refresh token lives here instead of a cookie. */
  store?: SecureTokenStore;
  /** Which app is calling. */
  client?: ClientIdentity;
}

const REFRESH_TIMEOUT_MS = 10_000;

/** Per server: the cookie two tabs would race for is that server's. */
const LOCK_NAME = 'tropis-auth-refresh';

/** Headers every cookie-authenticated auth endpoint requires. */
export function authEndpointHeaders(): Record<string, string> {
  return { [HEADERS.CLIENT]: CLIENT_HEADER_VALUE };
}

/** Headers that select the native session flow. */
export function nativeEndpointHeaders(): Record<string, string> {
  return { [HEADERS.CLIENT]: NATIVE_CLIENT_HEADER_VALUE };
}

async function quietly<T>(run: () => Promise<T>): Promise<T | undefined> {
  try {
    return await run();
  } catch {
    return undefined;
  }
}

interface LockManagerLike {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>;
}

function withLock<T>(name: string, run: () => Promise<T>): Promise<T> {
  const locks = (
    globalThis.navigator as { locks?: LockManagerLike } | undefined
  )?.locks;
  return locks ? locks.request(name, run) : run();
}

export function createRefresher(
  restBaseUrl: string,
  tokens: Pick<TokenStore, 'setToken' | 'clearToken'>,
  options: RefresherOptions = {},
): OwnRefresher {
  const {
    fetchImpl,
    traceparent,
    timeoutMs = REFRESH_TIMEOUT_MS,
    store,
    client,
  } = options;
  const send = clientFetch(client, fetchImpl);
  let inFlight: Promise<RefreshOutcome> | null = null;
  const base = `${restBaseUrl.replace(/\/$/, '')}/api/auth`;

  const post = async (url: string, init: RequestInit) => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    try {
      const res = await send(url, {
        ...init,
        method: 'POST',
        signal: abort.signal,
      });
      // Read here, under the timer: a body can stall after its headers came.
      return { ok: res.ok, status: res.status, body: await res.text() };
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  };

  const endSession = async (): Promise<RefreshOutcome> => {
    if (store) await quietly(() => store.clear());
    tokens.clearToken();
    return { status: 'ended' };
  };

  const run = async (): Promise<RefreshOutcome> => {
    let res: Awaited<ReturnType<typeof post>>;
    const trace = { [HEADERS.TRACEPARENT]: resolveTraceparent(traceparent) };
    if (store) {
      const refreshToken = await quietly(() => store.get());
      if (!refreshToken) return endSession();
      res = await post(`${base}/native/refresh`, {
        credentials: 'omit',
        headers: {
          ...nativeEndpointHeaders(),
          ...trace,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ refreshToken }),
      });
    } else {
      res = await post(`${base}/refresh`, {
        credentials: 'include',
        headers: { ...authEndpointHeaders(), ...trace },
      });
    }
    // Network error or timeout: the session may still be valid; keep it.
    if (!res) return { status: 'unreachable' };
    if (
      res.status === 204 ||
      res.status === 401 ||
      res.status === 403 ||
      (store && res.status === 400)
    ) {
      return endSession();
    }
    if (!res.ok) return { status: 'unreachable' };
    const data = parseTokens(res.body);
    if (!data.accessToken || (store && !data.refreshToken)) {
      return endSession();
    }
    // The server has already rotated the token: if the new one cannot be
    // stored, the stored one is revoked, so the session ends now rather than
    // on the next refresh.
    if (store) {
      try {
        await store.set(data.refreshToken!);
      } catch {
        return endSession();
      }
    }
    tokens.setToken(data.accessToken);
    return { status: 'refreshed', token: data.accessToken };
  };

  const track = (next: Promise<RefreshOutcome>): Promise<RefreshOutcome> => {
    inFlight = next;
    const done = () => {
      // A sign-out may have taken its place.
      if (inFlight === next) inFlight = null;
    };
    next.then(done, done);
    return next;
  };
  const lock = `${LOCK_NAME}:${base}`;
  const outcome = (): Promise<RefreshOutcome> =>
    inFlight ?? track(withLock(lock, run));
  const signOut: OwnRefresher['signOut'] = async (revoke) => {
    const before = inFlight;
    let revoked: Promise<void> | undefined;
    await track(
      (async () => {
        const last = await before;
        return withLock(lock, async () => {
          revoked = revoke(last?.status === 'refreshed' ? last.token : null);
          await quietly(() => revoked!);
          return endSession();
        });
      })(),
    );
    await revoked;
  };
  const refresh = async (): Promise<string | null> => {
    const result = await outcome();
    return result.status === 'refreshed' ? result.token : null;
  };
  return Object.assign(refresh, { outcome, signOut });
}

function parseTokens(body: string): {
  accessToken?: string;
  refreshToken?: string;
} {
  try {
    return JSON.parse(body) as ReturnType<typeof parseTokens>;
  } catch {
    return {};
  }
}
