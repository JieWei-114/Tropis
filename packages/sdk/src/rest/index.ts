/**
 * Typed fetch helpers for the REST endpoints (auth, multipart uploads,
 * health) that are not RPC methods. Authenticated
 * requests refresh-on-401 and retry once.
 *
 * Auth endpoints run with `credentials: 'include'` and the x-tropis-client
 * header: the server keeps the refresh token in an httpOnly cookie scoped to
 * /api/auth and rejects cookie-authenticated calls without that header
 * (AUTH_CSRF_REJECTED). With `nativeSession`, a native shell sends
 * `x-tropis-client: native` without credentials instead, and login and the
 * OAuth exchange answer the refresh token in the body.
 */
import { HEADERS } from '@tropis/shared';
import {
  authEndpointHeaders,
  nativeEndpointHeaders,
  type Refresher,
} from '../auth/refresh';
import { clientFetch, type ClientIdentity } from '../client-version';
import { isProblemBody, NetworkError, readApiError } from '../errors/index';
import { resolveTraceparent, type TraceparentProvider } from '../trace/index';

/** Per-call options of a read. */
export interface RequestOptions {
  /**
   * Cancels the request, e.g. TanStack Query's signal when the component
   * unmounts or a newer search replaces it. A cancelled call rejects with the
   * AbortError, never with a NetworkError, so it is not retried.
   */
  signal?: AbortSignal;
}

/**
 * A signal that aborts when any of `signals` does. `AbortSignal.any` where
 * the runtime has it; older WebViews (iOS before 17.4) get the same by hand.
 */
function anySignal(signals: AbortSignal[]): AbortSignal {
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(signals);
  const controller = new AbortController();
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      break;
    }
    signal.addEventListener('abort', () => controller.abort(signal.reason), {
      once: true,
    });
  }
  return controller.signal;
}

export interface RestOptions {
  /** REST API origin, e.g. http://localhost:3100 (the SDK appends /api). */
  baseUrl: string;
  /** Returns the current bearer token, or null when unauthenticated. */
  getToken?: () => string | null;
  /** Refresh-on-401 hook (shared single-flight with the RPC client). */
  refresh?: Refresher;
  /**
   * Whose token it is. A call is not repeated when the refreshed token is
   * somebody else's, who signed in in another tab: they did not ask for it.
   */
  getUserId?: () => string | null;
  /** Per-request timeout. Defaults to REST_TIMEOUT_MS. */
  timeoutMs?: number;
  /**
   * Tenant sent as X-Tenant-ID. Required for calls made without a token
   * (login, sign-up); with a token the backend takes the token's tenant and
   * rejects a different one (TENANT_MISMATCH).
   */
  tenantId?: string;
  /** Active W3C traceparent per call; a fresh trace when it returns none. */
  traceparent?: TraceparentProvider;
  /** Native session flow: refresh token in the body, no cookie. */
  nativeSession?: boolean;
  /** Which app is calling. */
  client?: ClientIdentity;
}

/**
 * Matches the RPC transport's default. Without a timeout a hung connection
 * never settles, so callers (e.g. the login button) spin forever with no error.
 */
const REST_TIMEOUT_MS = 10_000;

/**
 * Body of login and OAuth exchange. The browser gets the access token only
 * (the refresh token is the cookie); a native session also gets
 * `refreshToken`.
 */
export interface AccessTokenResponse {
  accessToken: string;
  refreshToken?: string;
}

export type OAuthProvider = 'google' | 'github';

/**
 * Whether the server can take traffic; anyone may ask, so it says no more.
 * What it runs on is `api.admin.getStack()`.
 */
export interface HealthStatus {
  /** `error` when a dependency the server cannot run without is down. */
  status: 'ok' | 'error';
}

export interface RestClient {
  /** POST /api/auth/login — sets the refresh cookie, returns the access token. */
  login(email: string, password: string): Promise<AccessTokenResponse>;
  /**
   * POST /api/auth/oauth/exchange — trades the one-time code of an OAuth
   * callback, with the PKCE verifier of the sign-in that produced it, for an
   * access token (and the refresh cookie).
   */
  exchangeOAuthCode(
    code: string,
    verifier: string,
  ): Promise<AccessTokenResponse>;
  /**
   * URL of GET /api/auth/{provider}, which starts an OAuth sign-in; a native
   * shell passes its custom-scheme `redirect` to be returned to.
   */
  oauthStartUrl(
    provider: OAuthProvider,
    challenge: string,
    redirect?: string,
  ): string;
  /**
   * POST /api/auth/logout — revokes the session and clears the cookie; a
   * native session posts /api/auth/native/logout with its refresh token.
   * Rejects when it did not get through: the session is then still valid.
   * `accessToken` is revoked too; left out, it is the client's own.
   */
  logout(tokens?: {
    accessToken?: string | null;
    refreshToken?: string;
  }): Promise<void>;
  /** POST /api/users/:id/avatar — multipart upload, returns the avatar URL. */
  uploadAvatar(userId: string, file: File): Promise<string>;
  /**
   * GET /api/users/:id/avatar-url — a URL of the user's newest picture, valid
   * for an hour, or null when there is none.
   */
  avatarUrl(userId: string, request?: RequestOptions): Promise<string | null>;
  /** GET /api/health — whether the server can take traffic. */
  getHealth(request?: RequestOptions): Promise<HealthStatus>;
}

export function createRestClient(options: RestOptions): RestClient {
  const {
    baseUrl,
    getToken,
    refresh,
    getUserId,
    timeoutMs = REST_TIMEOUT_MS,
    tenantId,
    traceparent,
    nativeSession = false,
    client,
  } = options;
  const send = clientFetch(client);
  const tenantHeaders: Record<string, string> = tenantId
    ? { [HEADERS.TENANT]: tenantId }
    : {};
  const apiBase = `${baseUrl.replace(/\/$/, '')}/api`;

  /**
   * fetch with a hard deadline for the whole answer. The body is read here too:
   * it can stall after the headers came, and the caller would wait forever.
   */
  async function timedFetch(
    input: string,
    init: RequestInit = {},
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const caller = init.signal ?? undefined;
    const signal = caller
      ? anySignal([caller, controller.signal])
      : controller.signal;
    try {
      const res = await send(input, { ...init, signal });
      // Null for an empty body: a 204 may not have one.
      return new Response((await res.text()) || null, res);
    } catch (err) {
      // The caller cancelled: not a failure of the request, so it keeps its
      // own error and is neither reported nor retried as a network one.
      if (caller?.aborted) throw err;
      if ((err as Error).name === 'AbortError') {
        throw new NetworkError(
          `Request timed out after ${timeoutMs}ms: ${input}`,
          err,
        );
      }
      // fetch rejects with a TypeError only when no response arrived.
      if (err instanceof TypeError) {
        throw new NetworkError(`Network request failed: ${input}`, err);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  const traceHeaders = (): Record<string, string> => ({
    [HEADERS.TRACEPARENT]: resolveTraceparent(traceparent),
  });

  const bearer = (): Record<string, string> => {
    const token = getToken?.();
    return token ? { Authorization: `Bearer ${token}` } : {};
  };

  /**
   * Authenticated fetch: on 401, refresh once and retry with the new token,
   * when it is still the same person's.
   */
  async function authedFetch(
    input: string,
    init: RequestInit = {},
  ): Promise<Response> {
    const trace = traceHeaders();
    const withAuth = (): RequestInit => ({
      ...init,
      headers: {
        ...trace,
        ...(init.headers as Record<string, string>),
        ...tenantHeaders,
        ...bearer(),
      },
    });
    const caller = getUserId?.();
    let res = await timedFetch(input, withAuth());
    if (res.status === 401 && refresh) {
      const token = await refresh();
      // The retry gets its own fresh deadline.
      if (token && (!caller || getUserId?.() === caller))
        res = await timedFetch(input, withAuth());
    }
    return res;
  }

  async function json<T>(res: Response): Promise<T> {
    if (!res.ok) throw await readApiError(res);
    return (await res.json()) as T;
  }

  /** POST to an auth endpoint, in the cookie or the native session flow. */
  function authPost(
    path: string,
    body?: unknown,
    {
      headers,
      ...init
    }: RequestInit & { headers?: Record<string, string> } = {},
  ): Promise<Response> {
    return timedFetch(`${apiBase}/auth/${path}`, {
      ...init,
      method: 'POST',
      credentials: nativeSession ? 'omit' : 'include',
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...traceHeaders(),
        ...tenantHeaders,
        ...(nativeSession ? nativeEndpointHeaders() : authEndpointHeaders()),
        ...bearer(),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  return {
    async login(email, password) {
      // RFC 9457 problem details carry the reason; readApiError turns them
      // into an error whose message is fit to show (field reasons first).
      return json<AccessTokenResponse>(
        await authPost('login', { email, password }),
      );
    },

    async exchangeOAuthCode(code, verifier) {
      return json<AccessTokenResponse>(
        await authPost('oauth/exchange', { code, verifier }),
      );
    },

    oauthStartUrl(provider, challenge, redirect) {
      const query = new URLSearchParams({ challenge });
      if (redirect) query.set('redirect', redirect);
      return `${apiBase}/auth/${provider}?${query.toString()}`;
    },

    async logout({ accessToken, refreshToken } = {}) {
      // `keepalive`: people sign out and close the tab. Without it the browser
      // drops the request with the page, and the session lives on.
      const last = {
        keepalive: true,
        headers: accessToken
          ? { Authorization: `Bearer ${accessToken}` }
          : undefined,
      };
      const res = await (nativeSession
        ? authPost('native/logout', refreshToken ? { refreshToken } : {}, last)
        : authPost('logout', undefined, last));
      if (!res.ok) throw await readApiError(res);
    },

    async uploadAvatar(userId, file) {
      const form = new FormData();
      form.append('file', file);
      const res = await authedFetch(
        `${apiBase}/users/${encodeURIComponent(userId)}/avatar`,
        { method: 'POST', body: form },
      );
      return (await json<{ url: string }>(res)).url;
    },

    async avatarUrl(userId, request = {}) {
      const res = await authedFetch(
        `${apiBase}/users/${encodeURIComponent(userId)}/avatar-url`,
        { signal: request.signal },
      );
      if (res.status === 204 || res.status === 404) return null;
      return (await json<{ url?: string | null }>(res)).url ?? null;
    },

    async getHealth(request: RequestOptions = {}) {
      const res = await timedFetch(`${apiBase}/health`, {
        headers: traceHeaders(),
        signal: request.signal,
      });
      if (res.ok) return { status: 'ok' };
      // A 503 is an answer (HEALTH_CHECK_FAILED), not a failure to get one.
      const body: unknown = await res
        .clone()
        .json()
        .catch(() => undefined);
      if (res.status === 503 && isProblemBody(body)) {
        return { status: 'error' };
      }
      throw await readApiError(res);
    },
  };
}
