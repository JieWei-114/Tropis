/**
 * High-level API facade — wraps the generated connect-es clients in a flat,
 * domain-typed function surface so callers never touch proto messages or
 * transport details.
 */

import { timestampMs, type Timestamp } from '@bufbuild/protobuf/wkt';
import { createAdminApi, type AdminApi } from './admin';
import { createAdminSdk, createSdk, type Sdk } from './client/index';
import {
  createRestClient,
  type HealthStatus,
  type OAuthProvider,
  type RequestOptions,
  type RestClient,
} from './rest/index';
import { clearLegacyTokens, createTokenStore } from './auth/token';
import type { Session } from './auth/session';
import { createRefresher } from './auth/refresh';
import type { ClientIdentity } from './client-version';
import { NetworkError } from './errors/index';
import { beginPkce, takePkceVerifier } from './auth/pkce';
import type { SecureTokenStore } from './auth/session-store';
import { HEADERS, DEFAULT_NATIVE_OAUTH_REDIRECT } from '@tropis/shared';
import type { UserResponse } from './gen/user/v1/user_pb';
import type { EventResponse } from './gen/analytics/v1/analytics_pb';
import type { TraceparentProvider } from './trace/index';
import {
  isoTime,
  PATCHABLE,
  type AnalyticsEvent,
  type AnalyticsStats,
  type CreateUserPayload,
  type CurrentUser,
  type EventType,
  type EventPage,
  type ListEventsOptions,
  type MinutelyStat,
  type PatchUserPayload,
  type ReplaceUserPayload,
  type TrackingInsights,
  type User,
} from './types';

// ── Mappers (proto messages → domain types; int64 comes back as bigint) ──────

/** Epoch ms from the Timestamp field, falling back to the deprecated int64 one. */
function epochMs(time: Timestamp | undefined, legacy: bigint): number {
  return time ? timestampMs(time) : Number(legacy);
}

function toUser(u: UserResponse): User {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    age: u.age,
    status: (u.status || 'active') as User['status'],
    loginCount: u.loginCount,
    roles: u.roles,
    createdAt: isoTime(u.createdAt),
    updatedAt: isoTime(u.updatedAt),
  };
}

function toEvent(e: EventResponse): AnalyticsEvent {
  let metadata: Record<string, unknown> = {};
  try {
    if (e.metadata)
      metadata = JSON.parse(e.metadata) as Record<string, unknown>;
  } catch {
    metadata = {};
  }
  return {
    eventId: e.eventId,
    eventType: e.eventType,
    userId: e.userId,
    metadata,
    timestamp: epochMs(e.eventTime, e.timestamp),
  };
}

// ── Api ───────────────────────────────────────────────────────────────────────

export interface ApiOptions {
  /** Backend RPC endpoint (Connect protocol), e.g. http://localhost:50051. */
  rpcBaseUrl: string;
  /**
   * Admin RPC endpoint, e.g. http://localhost:50071. Only an app for admins
   * sets it; the api then has `admin`.
   */
  adminRpcBaseUrl?: string;
  /** REST API origin (avatar upload etc.). */
  restBaseUrl: string;
  /** Per-RPC deadline in milliseconds. */
  timeoutMs?: number;
  /**
   * Tenant sent as X-Tenant-ID. Required for calls made without a token
   * (login, sign-up); with a token the backend takes the token's tenant and
   * rejects a different one (TENANT_MISMATCH).
   */
  tenantId?: string;
  /** Active W3C traceparent per call; a fresh trace when it returns none. */
  traceparent?: TraceparentProvider;
  /**
   * Native session mode, for the Tauri and Capacitor shells: the refresh
   * token lives in this OS secure store instead of the httpOnly cookie.
   * Omit it in a browser.
   */
  secureTokenStore?: SecureTokenStore;
  /**
   * Native mode: the custom-scheme URL an OAuth sign-in returns to; must be
   * in the server's NATIVE_OAUTH_REDIRECTS. Defaults to tropis://auth/callback.
   */
  nativeOAuthRedirect?: string;
  /**
   * Native mode on a mobile OS: where the OAuth PKCE verifier waits while the
   * user signs in in the system browser, since the OS may kill the app in the
   * meantime and sessionStorage dies with it. A secure store, under its own
   * key (not the refresh token's). Omit it in a browser and on desktop.
   */
  pkceStore?: SecureTokenStore;
  /** Which app is calling; a server may refuse one that is too old. */
  client?: ClientIdentity;
}

export interface SignUpOptions {
  /**
   * Token of a solved challenge, for a server that asks for a human check
   * (it answers HUMAN_CHECK_REQUIRED without one). Works once.
   */
  humanCheckToken?: string;
}

export interface Api {
  /** Raw typed connect clients, for callers needing the full proto surface. */
  clients: Sdk;
  rest: RestClient;

  /**
   * This client's access token (in memory only) and its refresh. Give it to
   * what connects on its own: @tropis/sdk/realtime, @tropis/sdk/tracking.
   */
  session: Session;
  /** Stops listening to other tabs; the client is done with. */
  close: () => void;

  // Auth
  login: (email: string, password: string) => Promise<void>;
  /**
   * Restores the session on app start from the refresh cookie (native: the
   * secure store); resolves to whether a session exists. Rejects with a
   * NetworkError when the server cannot be reached, since that says nothing
   * about the session: the caller should retry, not sign the user out. With a
   * SecureStoreError when the secure store cannot be read: retry too, but
   * offer a sign-in in the end, for a store may stay unreadable. Also removes
   * tokens older SDK versions left in localStorage.
   */
  restoreSession: () => Promise<boolean>;
  /**
   * Starts an OAuth sign-in: keeps a PKCE verifier in sessionStorage and
   * resolves to the URL to navigate the browser to (native: to open in the
   * system browser; it returns to `nativeOAuthRedirect`).
   */
  startOAuthSignIn: (provider: OAuthProvider) => Promise<string>;
  /**
   * Finishes an OAuth sign-in: trades the one-time code from the callback
   * URL fragment (`/auth/callback#code=...`), with the verifier the start
   * stored, for an access token.
   */
  completeOAuthSignIn: (code: string) => Promise<void>;
  /**
   * Ends the session here and in other tabs at once, then revokes it on the
   * server. Rejects when the server could not be told: the refresh cookie is
   * then still valid, so call it again before anyone restores the session.
   * Called while somebody signs in, it leaves their new session alone.
   */
  logout: () => Promise<void>;

  // Own account (other people's accounts: `admin`)
  /** Registers the caller in the configured tenant, where it is open to it. */
  signUp: (body: CreateUserPayload, options?: SignUpOptions) => Promise<User>;
  fetchMe: (request?: RequestOptions) => Promise<User>;
  /**
   * Who the caller is and their roles in the tenant, as they are now. The
   * access token carries no roles. For deciding what to show only: the
   * server decides what is allowed on every call.
   */
  fetchCurrentUser: (request?: RequestOptions) => Promise<CurrentUser>;
  /**
   * Has the server keep the caller's answer to the tracking question, and
   * which wording (`notice`) it was given to, as proof of the consent.
   */
  recordTrackingConsent: (
    choice: 'granted' | 'denied',
    notice: string,
  ) => Promise<void>;
  replaceUser: (id: string, body: ReplaceUserPayload) => Promise<User>;
  patchUser: (id: string, body: PatchUserPayload) => Promise<User>;
  uploadAvatar: (userId: string, file: File) => Promise<string>;
  /** A URL of the user's picture, valid for an hour; null without one. */
  avatarUrl: (
    userId: string,
    request?: RequestOptions,
  ) => Promise<string | null>;

  // Health
  getHealth: (request?: RequestOptions) => Promise<HealthStatus>;

  // Analytics
  /**
   * Records an analytics event. `idempotencyKey` makes a retry safe: the
   * backend answers a repeat with the event it first recorded. A fresh key
   * is generated per call when none is given, so a retry of this call (the
   * token-refresh retry) records once; pass your own to retry across calls.
   */
  fireEvent: (
    eventType: EventType,
    userId: string,
    metadata?: Record<string, unknown>,
    idempotencyKey?: string,
  ) => Promise<AnalyticsEvent>;
  fetchStats: (request?: RequestOptions) => Promise<AnalyticsStats>;
  fetchRecent: (request?: RequestOptions) => Promise<AnalyticsEvent[]>;
  /** The events of the last 30 days, a page at a time. */
  listEvents: (
    options?: ListEventsOptions,
    request?: RequestOptions,
  ) => Promise<EventPage>;
  fetchMinutelyStats: (
    minutes?: number,
    request?: RequestOptions,
  ) => Promise<MinutelyStat[]>;

  // Tracking (user behavior) — read side; ingest goes through createTracker()
  fetchTrackingInsights: (
    days?: number,
    request?: RequestOptions,
  ) => Promise<TrackingInsights>;
}

/**
 * Tabs of one app tell each other about a logout ('logout') and a sign-in
 * (SignedIn). Named after the server, because the session they share is that
 * server's cookie.
 */
const AUTH_CHANNEL = 'tropis-auth';

/** Who signed in; never the token. */
interface SignedIn {
  signedIn: string | null;
}

function authChannel(restBaseUrl: string): BroadcastChannel | undefined {
  try {
    return typeof BroadcastChannel === 'undefined'
      ? undefined
      : new BroadcastChannel(`${AUTH_CHANNEL}:${restBaseUrl}`);
  } catch {
    return undefined;
  }
}

/** The api of an app for admins, which names the admin endpoint. */
export type ApiWithAdmin = Api & { admin: AdminApi };

export function createApi(
  options: ApiOptions & { adminRpcBaseUrl: string },
): ApiWithAdmin;
export function createApi(options: ApiOptions): Api;
export function createApi(options: ApiOptions): Api | ApiWithAdmin {
  const tokens = createTokenStore();
  const { getToken, getUserId, setToken, clearToken } = tokens;
  const store = options.secureTokenStore;
  const nativeSession = store !== undefined;
  // From a logout until the next sign-in: a refresh that was under way when
  // the user left must not bring the session back.
  let left = false;
  tokens.onTokenChange((token) => {
    if (token) left = false;
  });
  // Shared single-flight refresher — both transports refresh-on-401 through it.
  const refresh = createRefresher(
    options.restBaseUrl,
    {
      setToken: (token) => {
        if (!left) setToken(token);
      },
      clearToken,
    },
    {
      traceparent: options.traceparent,
      store,
      client: options.client,
      hasLeft: () => left,
    },
  );
  const leave = () => {
    left = true;
    clearToken();
  };
  /**
   * The logout under way. A sign-in waits for it: its answer drops the refresh
   * cookie, which would by then be the new session's.
   */
  let leaving: Promise<void> = Promise.resolve();
  /** The sign-in under way; it rejects when it fails. */
  let entering: Promise<void> | undefined;
  const channel = authChannel(options.restBaseUrl);
  /**
   * Somebody signed in in another tab, so the cookie is theirs: this tab gets
   * its token by a refresh, which tells no other tab. The same person again
   * changes nothing here.
   */
  const follow = async (userId: string | null) => {
    if (getUserId() === userId) return;
    await leaving.catch(() => undefined);
    left = false;
    await refresh.outcome();
    // That may have been one already under way, with the cookie from before.
    if (getUserId() !== userId) await refresh.outcome();
  };
  channel?.addEventListener(
    'message',
    ({ data }: MessageEvent<'logout' | SignedIn>) => {
      if (data === 'logout') leave();
      else void follow(data.signedIn).catch(() => undefined);
    },
  );
  const rpc = {
    getToken,
    getUserId,
    timeoutMs: options.timeoutMs,
    tenantId: options.tenantId,
    traceparent: options.traceparent,
    refresh,
    client: options.client,
  };
  const clients = createSdk({ ...rpc, baseUrl: options.rpcBaseUrl });
  const rest = createRestClient({
    baseUrl: options.restBaseUrl,
    getToken,
    getUserId,
    tenantId: options.tenantId,
    traceparent: options.traceparent,
    refresh,
    nativeSession,
    client: options.client,
  });

  /** Keeps a new session: the refresh token (native) first, then the access token. */
  const startSession = async (
    {
      accessToken,
      refreshToken,
    }: { accessToken?: string; refreshToken?: string },
    failure: string,
  ): Promise<void> => {
    if (!accessToken) throw new Error(failure);
    if (store) {
      if (!refreshToken) throw new Error(failure);
      await store.set(refreshToken);
    }
    setToken(accessToken);
    channel?.postMessage({ signedIn: getUserId() } satisfies SignedIn);
  };

  /** Signs in with `run`, once a logout under way is over. */
  const enter = async (run: () => Promise<void>): Promise<void> => {
    const attempt = leaving.catch(() => undefined).then(run);
    entering = attempt;
    try {
      await attempt;
    } finally {
      if (entering === attempt) entering = undefined;
    }
  };

  const fetchRecent = async (
    request: RequestOptions = {},
  ): Promise<AnalyticsEvent[]> => {
    const res = await clients.analytics.getRecent(
      {},
      { signal: request.signal },
    );
    return res.events.map(toEvent);
  };

  const api: Api = {
    clients,
    rest,

    session: { ...tokens, refresh },
    close: () => channel?.close(),

    login: (email, password) =>
      enter(async () => {
        // Login over REST (not RPC): the REST endpoint runs the full
        // AuthService (lockout) and sets the refresh cookie that keeps the
        // session alive; RPC Login only returns an access token.
        await startSession(
          await rest.login(email, password),
          'Login failed: no token in response',
        );
      }),

    async restoreSession() {
      clearLegacyTokens();
      if (getToken()) return true;
      const result = await refresh.outcome();
      if (result.status === 'unreachable') {
        if (result.storeError) throw result.storeError;
        throw new NetworkError(
          'Cannot reach the server to restore the session',
        );
      }
      return result.status === 'refreshed';
    },

    async startOAuthSignIn(provider) {
      return rest.oauthStartUrl(
        provider,
        await beginPkce(options.pkceStore),
        nativeSession
          ? (options.nativeOAuthRedirect ?? DEFAULT_NATIVE_OAUTH_REDIRECT)
          : undefined,
      );
    },

    completeOAuthSignIn: (code) =>
      enter(async () => {
        const verifier = await takePkceVerifier(options.pkceStore);
        if (!verifier) {
          throw new Error(
            'This sign-in was not started in this browser tab; start it again',
          );
        }
        await startSession(
          await rest.exchangeOAuthCode(code, verifier),
          'Sign-in failed: no token in response',
        );
      }),

    logout() {
      // A logout tried again while somebody signs in: the new session takes
      // the place of the old one, and must not be ended in its stead.
      if (entering) return entering.catch(() => api.logout());
      const held = getToken();
      // Gone here before the answer, however long that takes.
      leave();
      channel?.postMessage('logout');
      leaving = refresh.signOut(async (renewed) => {
        const refreshToken = await store?.get().catch(() => null);
        // The server revokes both tokens.
        await rest.logout({
          accessToken: renewed ?? held,
          refreshToken: refreshToken ?? undefined,
        });
      });
      return leaving;
    },

    async fetchMe(request) {
      return toUser(await clients.users.getMe({}, { signal: request?.signal }));
    },

    async recordTrackingConsent(choice, notice) {
      await clients.users.recordTrackingConsent({ choice, notice });
    },

    async fetchCurrentUser(request) {
      const { userId, email, roles, permissions, featuresOff } =
        await clients.auth.getCurrentUser({}, { signal: request?.signal });
      return { userId, email, roles, permissions, featuresOff };
    },

    async signUp(body, { humanCheckToken } = {}) {
      return toUser(
        await clients.users.signUp(
          {
            name: body.name,
            email: body.email,
            password: body.password,
            age: body.age ?? 0,
          },
          humanCheckToken
            ? { headers: { [HEADERS.HUMAN_CHECK]: humanCheckToken } }
            : undefined,
        ),
      );
    },

    async replaceUser(id, body) {
      return toUser(
        await clients.users.replace({
          id,
          name: body.name,
          email: body.email,
          status: body.status,
          password: body.password ?? '',
          age: body.age ?? 0,
          currentPassword: body.currentPassword ?? '',
        }),
      );
    },

    async patchUser(id, body) {
      // The mask names exactly the fields the caller gave, so a 0 (age) is
      // written instead of read as "not set".
      const paths = PATCHABLE.filter((field) => body[field] !== undefined);
      return toUser(
        await clients.users.update({
          id,
          name: body.name ?? '',
          email: body.email ?? '',
          password: body.password ?? '',
          age: body.age ?? 0,
          status: body.status ?? '',
          currentPassword: body.currentPassword ?? '',
          updateMask: { paths },
        }),
      );
    },

    uploadAvatar: (userId, file) => rest.uploadAvatar(userId, file),
    avatarUrl: (userId, request) => rest.avatarUrl(userId, request),
    getHealth: (request) => rest.getHealth(request),

    async fireEvent(eventType, userId, metadata, idempotencyKey) {
      const res = await clients.analytics.createEvent({
        eventType,
        userId,
        metadata: metadata ? JSON.stringify(metadata) : '',
        idempotencyKey: idempotencyKey ?? globalThis.crypto.randomUUID(),
      });
      return toEvent(res);
    },

    async fetchStats(request) {
      const res = await clients.analytics.getStats(
        {},
        { signal: request?.signal },
      );
      return {
        totalEvents: res.totalEvents,
        byType: res.byType.map((s) => ({
          eventType: s.eventType,
          count: s.count,
          lastSeen: epochMs(s.lastSeenTime, s.lastSeen),
        })),
        cachedAt: epochMs(res.cacheTime, res.cachedAt),
        fromCache: res.fromCache,
      };
    },

    fetchRecent,

    async listEvents(
      { pageSize = 0, pageToken = '', eventType = '', userId = '' } = {},
      request,
    ) {
      const res = await clients.analytics.listEvents(
        { pageSize, pageToken, eventType, userId },
        { signal: request?.signal },
      );
      return {
        events: res.events.map(toEvent),
        nextPageToken: res.nextPageToken,
      };
    },

    async fetchMinutelyStats(minutes = 60, request) {
      const res = await clients.analytics.getMinutelyStats(
        { minutes },
        { signal: request?.signal },
      );
      return res.stats.map((s) => ({
        windowMs: epochMs(s.windowStartTime, s.windowMs),
        eventType: s.eventType,
        count: s.count,
      }));
    },

    async fetchTrackingInsights(days = 7, request) {
      const res = await clients.tracking.getInsights(
        { days },
        { signal: request?.signal },
      );
      return {
        topPages: res.topPages.map((p) => ({ page: p.page, count: p.count })),
        eventsByName: res.eventsByName.map((e) => ({
          eventName: e.eventName,
          count: e.count,
        })),
        dailyUniques: res.dailyUniques.map((d) => ({
          day: d.day,
          uniques: d.uniques,
        })),
        recent: res.recent.map((r) => {
          let props: Record<string, unknown> = {};
          try {
            if (r.props) props = JSON.parse(r.props) as Record<string, unknown>;
          } catch {
            props = {};
          }
          return {
            eventId: r.eventId,
            eventName: r.eventName,
            anonymousId: r.anonymousId,
            userId: r.userId,
            sessionId: r.sessionId,
            page: r.page,
            props,
            timestamp: epochMs(r.eventTime, r.timestamp),
          };
        }),
        funnel: res.funnel.map((s) => ({ step: s.step, users: s.users })),
      };
    },
  };

  if (!options.adminRpcBaseUrl) return api;
  const admin = createAdminApi(
    createAdminSdk({ ...rpc, baseUrl: options.adminRpcBaseUrl }),
    refresh,
    getUserId,
  );
  return { ...api, admin };
}
