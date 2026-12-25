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
 * Locks API serialises refreshes across tabs, so two tabs do not present the
 * same rotating cookie at once. The one exception is a tab the browser froze in
 * the middle of a refresh: the next one takes the lock from it (withLock).
 */

import {
  CLIENT_HEADER_VALUE,
  HEADERS,
  NATIVE_CLIENT_HEADER_VALUE,
} from '@tropis/shared';
import { clientFetch, type ClientIdentity } from '../client-version';
import { SecureStoreError } from '../errors/index';
import type { TokenStore } from './token';
import type { SecureTokenStore } from './session-store';
import { resolveTraceparent, type TraceparentProvider } from '../trace/index';

/** Resolves to the new access token, or null when there is none to use. */
export type Refresher = () => Promise<string | null>;

/**
 * Why a refresh ended as it did. `unreachable` (no answer, a timeout or a
 * 5xx, or a secure store that could not be read) says nothing about the
 * session, which may well still be valid; only `ended` means that there is
 * none, or that the server refused it.
 */
export type RefreshOutcome =
  | { status: 'refreshed'; token: string }
  | { status: 'ended' }
  | { status: 'unreachable'; storeError?: SecureStoreError };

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
  /**
   * Whether the person here signed out: nobody is given a token then, and no
   * refresh starts. What was open asks for one as soon as theirs is gone.
   */
  hasLeft?: () => boolean;
}

const REFRESH_TIMEOUT_MS = 10_000;
/** Longer than a refresh or a sign-out may take: who has the lock is frozen. */
const FROZEN_MS = REFRESH_TIMEOUT_MS + 5_000;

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

/**
 * Runs `run` while no other tab has the lock. A phone may freeze a tab that has
 * it, which would block every other one: when the same tab still has it after
 * FROZEN_MS, it is taken away. The time counts per holder, so a queue of slow
 * tabs is waited for. What the frozen tab had begun goes on when it wakes.
 */
async function withLock<T>(name: string, run: () => Promise<T>): Promise<T> {
  const locks = globalThis.navigator?.locks as LockManager | undefined;
  if (!locks) return run();
  let running: Promise<T> | undefined;
  const request = async (options: LockOptions): Promise<T> => {
    try {
      return await locks.request(name, options, () => (running = run()));
    } catch (err) {
      if (running) return running; // it was taken from this tab
      throw err;
    }
  };

  const waiting = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watch = async (before?: string) => {
    const { held } = await locks.query();
    const holder = held?.find((lock) => lock.name === name)?.clientId;
    if (running) return;
    if (holder && holder === before) waiting.abort();
    else timer = setTimeout(() => void quietly(() => watch(holder)), FROZEN_MS);
  };
  void quietly(watch);
  try {
    return await request({ signal: waiting.signal });
  } catch (err) {
    if (running || !waiting.signal.aborted) throw err;
    return await request({ steal: true });
  } finally {
    clearTimeout(timer);
  }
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
    hasLeft = () => false,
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
      let refreshToken: string | null;
      try {
        refreshToken = await store.get();
      } catch (err) {
        // A locked keychain: the token may well be in it, so it stays there.
        return {
          status: 'unreachable',
          storeError: new SecureStoreError(err),
        };
      }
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
  const outcome = async (): Promise<RefreshOutcome> => {
    if (!hasLeft()) {
      const result = await (inFlight ?? track(withLock(lock, run)));
      if (!hasLeft()) return result;
    }
    return { status: 'ended' };
  };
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
