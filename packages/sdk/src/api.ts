/**
 * High-level API facade — wraps the generated connect-es clients in a flat,
 * domain-typed function surface so callers never touch proto messages or
 * transport details.
 */

import { timestampMs, type Timestamp } from '@bufbuild/protobuf/wkt';
import { createSdk, type Sdk } from './client/index';
import {
  createRestClient,
  type HealthStatus,
  type OAuthProvider,
  type OnboardingWorkflows,
  type RequestOptions,
  type RestClient,
  type UserRolesOptions,
  type UserRolesPage,
} from './rest/index';
import {
  clearLegacyTokens,
  clearToken,
  getToken as getStoredToken,
  setToken,
} from './auth/token';
import { createRefresher } from './auth/refresh';
import { NetworkError } from './errors/index';
import { beginPkce, takePkceVerifier } from './auth/pkce';
import type { SecureTokenStore } from './auth/session-store';
import { DEFAULT_NATIVE_OAUTH_REDIRECT } from '@tropis/shared';
import type { UserResponse } from './gen/user/v1/user_pb';
import type { EventResponse } from './gen/analytics/v1/analytics_pb';
import type { TraceparentProvider } from './trace/index';

// ── Domain types (same shapes the frontend already uses) ─────────────────────

export interface User {
  id: string;
  name: string;
  email: string;
  age: number;
  status: 'active' | 'inactive';
  loginCount: number;
}

export interface AnalyticsEvent {
  eventId: string;
  eventType: string;
  userId: string;
  metadata: Record<string, unknown>;
  timestamp: number;
}

export interface EventTypeStat {
  eventType: string;
  count: number;
  lastSeen: number;
}

export interface AnalyticsStats {
  totalEvents: number;
  byType: EventTypeStat[];
  cachedAt: number;
  fromCache: boolean;
}

export interface MinutelyStat {
  windowMs: number;
  eventType: string;
  count: number;
}

export interface CreateUserPayload {
  name: string;
  email: string;
  password: string;
  age?: number;
}
export interface ReplaceUserPayload {
  name: string;
  email: string;
  password?: string;
  age?: number;
  status: 'active' | 'inactive';
  /** The caller's current password; required to change their own password or email. */
  currentPassword?: string;
}
/** The fields a PATCH can write; each is an update_mask path. */
const PATCHABLE = ['name', 'email', 'password', 'age', 'status'] as const;

export interface PatchUserPayload {
  name?: string;
  email?: string;
  password?: string;
  age?: number;
  status?: 'active' | 'inactive';
  /** The caller's current password; required to change their own password or email. */
  currentPassword?: string;
}

/** One page of users (AIP-158). */
export interface UserPage {
  users: User[];
  /** Pass as `pageToken` to read the next page; empty on the last page. */
  nextPageToken: string;
  /** Users across all pages. */
  totalSize: number;
}

export interface ListUsersOptions {
  /** Maximum users per page; the server default when omitted. */
  pageSize?: number;
  /** `nextPageToken` of the previous page; omit for the first page. */
  pageToken?: string;
}

export type EventType =
  | 'page_view'
  | 'button_click'
  | 'api_call'
  | 'error'
  | 'purchase';

// ── Tracking (user-behavior) insights ────────────────────────────────────────

export interface TrackingPageCount {
  page: string;
  count: number;
}

export interface TrackingEventCount {
  eventName: string;
  count: number;
}

export interface TrackingDailyUnique {
  day: string; // YYYY-MM-DD
  uniques: number;
}

export interface TrackingRecentEvent {
  eventId: string;
  eventName: string;
  anonymousId: string;
  userId: string;
  sessionId: string;
  page: string;
  props: Record<string, unknown>;
  timestamp: number;
}

export interface TrackingFunnelStep {
  step: string;
  users: number;
}

export interface TrackingInsights {
  topPages: TrackingPageCount[];
  eventsByName: TrackingEventCount[];
  dailyUniques: TrackingDailyUnique[];
  recent: TrackingRecentEvent[];
  funnel: TrackingFunnelStep[];
}

/** The signed-in user (AuthService.GetCurrentUser). */
export interface CurrentUser {
  userId: string;
  email: string;
  roles: string[];
}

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
  /** REST API origin (avatar upload etc.). */
  restBaseUrl: string;
  /**
   * Returns the current bearer token, or null. Defaults to the SDK's
   * in-memory store, which login, refresh and logout write.
   */
  getToken?: () => string | null;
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
}

export interface Api {
  /** Raw typed connect clients, for callers needing the full proto surface. */
  clients: Sdk;
  rest: RestClient;

  // Auth
  /** Current access token (memory only), or null. */
  getToken: () => string | null;
  login: (email: string, password: string) => Promise<void>;
  /**
   * Restores the session on app start from the refresh cookie (native: the
   * secure store); resolves to whether a session exists. Rejects with a
   * NetworkError when the server cannot be reached, since that says nothing
   * about the session: the caller should retry, not sign the user out. Also
   * removes tokens older SDK versions left in localStorage.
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
  /** Revokes the session server-side, then clears it locally and in other tabs. */
  logout: () => Promise<void>;

  // Users
  /** First page of users. */
  fetchUsers: (pageSize?: number, request?: RequestOptions) => Promise<User[]>;
  listUsers: (
    options?: ListUsersOptions,
    request?: RequestOptions,
  ) => Promise<UserPage>;
  fetchUser: (id: string, request?: RequestOptions) => Promise<User>;
  fetchMe: (request?: RequestOptions) => Promise<User>;
  /**
   * Who the caller is and their roles in the tenant, as they are now. The
   * access token carries no roles. For deciding what to show only: the
   * server decides what is allowed on every call.
   */
  fetchCurrentUser: (request?: RequestOptions) => Promise<CurrentUser>;
  createUser: (body: CreateUserPayload) => Promise<User>;
  replaceUser: (id: string, body: ReplaceUserPayload) => Promise<User>;
  patchUser: (id: string, body: PatchUserPayload) => Promise<User>;
  deleteUser: (id: string) => Promise<void>;
  searchUsers: (
    query: string,
    size?: number,
    request?: RequestOptions,
  ) => Promise<User[]>;
  findSimilarUsers: (
    userId: string,
    limit?: number,
    request?: RequestOptions,
  ) => Promise<User[]>;
  uploadAvatar: (userId: string, file: File) => Promise<string>;
  /** One page of user roles in the tenant (admin only). */
  getUserRoles: (
    options?: UserRolesOptions,
    request?: RequestOptions,
  ) => Promise<UserRolesPage>;
  /** Replaces a user's roles (admin only). */
  setUserRoles: (
    id: string,
    roles: string[],
  ) => Promise<{ id: string; roles: string[] }>;

  // Workflows
  listOnboardingWorkflows: (
    request?: RequestOptions,
  ) => Promise<OnboardingWorkflows>;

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

/** Tabs of one app tell each other about a logout. */
const AUTH_CHANNEL = 'tropis-auth';

function authChannel(): BroadcastChannel | undefined {
  try {
    return typeof BroadcastChannel === 'undefined'
      ? undefined
      : new BroadcastChannel(AUTH_CHANNEL);
  } catch {
    return undefined;
  }
}

export function createApi(options: ApiOptions): Api {
  const getToken = options.getToken ?? getStoredToken;
  const store = options.secureTokenStore;
  const nativeSession = store !== undefined;
  // Shared single-flight refresher — both transports refresh-on-401 through it.
  const refresh = createRefresher(options.restBaseUrl, {
    traceparent: options.traceparent,
    store,
  });
  const channel = authChannel();
  channel?.addEventListener('message', (e: MessageEvent) => {
    if (e.data === 'logout') clearToken();
  });
  const clients = createSdk({
    baseUrl: options.rpcBaseUrl,
    getToken,
    timeoutMs: options.timeoutMs,
    tenantId: options.tenantId,
    traceparent: options.traceparent,
    refresh,
  });
  const rest = createRestClient({
    baseUrl: options.restBaseUrl,
    getToken,
    tenantId: options.tenantId,
    traceparent: options.traceparent,
    refresh,
    nativeSession,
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
  };

  const listUsers = async (
    { pageSize = 0, pageToken = '' }: ListUsersOptions = {},
    request: RequestOptions = {},
  ): Promise<UserPage> => {
    const res = await clients.users.findAll(
      { pageSize, pageToken },
      { signal: request.signal },
    );
    return {
      users: res.users.map(toUser),
      nextPageToken: res.nextPageToken,
      totalSize: res.totalSize,
    };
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

  return {
    clients,
    rest,

    getToken,

    async login(email, password) {
      // Login over REST (not RPC): the REST endpoint runs the full
      // AuthService (lockout) and sets the refresh cookie that keeps the
      // session alive; RPC Login only returns an access token.
      await startSession(
        await rest.login(email, password),
        'Login failed: no token in response',
      );
    },

    async restoreSession() {
      clearLegacyTokens();
      if (getToken()) return true;
      const result = await refresh.outcome();
      if (result.status === 'unreachable') {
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

    async completeOAuthSignIn(code) {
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
    },

    async logout() {
      // Server first, while the access token is still at hand: the server
      // revokes it and the refresh token. rest.logout swallows its own
      // errors, so a network failure still clears the local session.
      if (store) {
        const refreshToken = await store.get().catch(() => null);
        await rest.logout(refreshToken ?? undefined);
        await store.clear().catch(() => undefined);
      } else {
        await rest.logout();
      }
      clearToken();
      channel?.postMessage('logout');
    },

    async fetchUsers(pageSize = 20, request) {
      return (await listUsers({ pageSize }, request)).users;
    },

    listUsers,

    async fetchUser(id, request) {
      return toUser(
        await clients.users.findById({ id }, { signal: request?.signal }),
      );
    },

    async fetchMe(request) {
      return toUser(await clients.users.getMe({}, { signal: request?.signal }));
    },

    async fetchCurrentUser(request) {
      const { userId, email, roles } = await clients.auth.getCurrentUser(
        {},
        { signal: request?.signal },
      );
      return { userId, email, roles };
    },

    async createUser(body) {
      return toUser(
        await clients.users.create({
          name: body.name,
          email: body.email,
          password: body.password,
          age: body.age ?? 0,
        }),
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

    async deleteUser(id) {
      await clients.users.delete({ id });
    },

    async searchUsers(query, size = 10, request) {
      const res = await clients.users.search(
        { query, pageSize: size },
        { signal: request?.signal },
      );
      return res.users.map(toUser);
    },

    async findSimilarUsers(userId, limit = 5, request) {
      const res = await clients.users.findSimilar(
        { userId, pageSize: limit },
        { signal: request?.signal },
      );
      return res.users.map(toUser);
    },

    uploadAvatar: (userId, file) => rest.uploadAvatar(userId, file),
    getUserRoles: (options, request) => rest.getUserRoles(options, request),
    setUserRoles: (id, roles) => rest.setUserRoles(id, roles),
    listOnboardingWorkflows: (request) => rest.listOnboardingWorkflows(request),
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
}
