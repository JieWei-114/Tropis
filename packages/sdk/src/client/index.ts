/**
 * Typed RPC clients generated from the v1 protos.
 *
 * Architecture:
 *   Browser  →  connect-web Connect transport (binary protobuf over HTTP/1.1
 *               or HTTP/2, plain fetch)
 *           →  backend public RPC listener (RPC_PUBLIC_PORT), which answers
 *               Connect, gRPC-Web and gRPC on the same port
 *
 * The Connect protocol is used because it needs no proxy and no trailers, so
 * errors and unary calls behave like ordinary HTTP in the browser. Binary
 * rather than JSON keeps payloads small and int64 fields exact.
 */

import {
  createClient,
  Code,
  ConnectError,
  type Client,
  type Interceptor,
  type Transport,
} from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-web';
import { AuthService } from '../gen/auth/v1/auth_pb';
import { UserService } from '../gen/user/v1/user_pb';
import { AnalyticsService } from '../gen/analytics/v1/analytics_pb';
import { ApiKeyAdminService } from '../gen/apikey/admin/v1/api_key_admin_pb';
import { MembershipAdminService } from '../gen/membership/admin/v1/membership_admin_pb';
import { MetricsAdminService } from '../gen/metrics/admin/v1/metrics_admin_pb';
import { OpsAdminService } from '../gen/ops/admin/v1/ops_admin_pb';
import { PointsAdminService } from '../gen/points/admin/v1/points_admin_pb';
import { TenantAdminService } from '../gen/tenant/admin/v1/tenant_admin_pb';
import { UserAdminService } from '../gen/user/admin/v1/user_admin_pb';
import { TrackingService } from '../gen/tracking/v1/tracking_pb';
import { HEADERS } from '@tropis/shared';
import type { Refresher } from '../auth/refresh';
import { clientFetch, type ClientIdentity } from '../client-version';
import { parseApiError } from '../errors/index';
import {
  TRACEPARENT_HEADER,
  resolveTraceparent,
  type TraceparentProvider,
} from '../trace/index';

export interface SdkOptions {
  /** Base URL of the backend RPC endpoint, e.g. http://localhost:50051 */
  baseUrl: string;
  /** Returns the current bearer token, or null when unauthenticated. */
  getToken?: () => string | null;
  /** Per-RPC deadline in milliseconds (default 10 s). */
  timeoutMs?: number;
  /** Called on an Unauthenticated response to mint a new access token; the
   *  call is retried once when it returns a token (refresh-on-401). */
  refresh?: Refresher;
  /**
   * Whose token it is. A call is not repeated when the refreshed token is
   * somebody else's, who signed in in another tab: they did not ask for it.
   */
  getUserId?: () => string | null;
  /**
   * Tenant sent as X-Tenant-ID. Required for calls made without a token
   * (login, sign-up); with a token the backend takes the token's tenant and
   * rejects a different one (TENANT_MISMATCH).
   */
  tenantId?: string;
  /** Active W3C traceparent per call; a fresh trace when it returns none. */
  traceparent?: TraceparentProvider;
  /** Which app is calling. */
  client?: ClientIdentity;
}

export interface Sdk {
  auth: Client<typeof AuthService>;
  users: Client<typeof UserService>;
  analytics: Client<typeof AnalyticsService>;
  tracking: Client<typeof TrackingService>;
}

/**
 * The admin tier (tropis.<domain>.admin.v1): its own listener and hostname,
 * so its own `baseUrl`. Every call needs a signed-in admin or operator.
 */
export interface AdminSdk {
  users: Client<typeof UserAdminService>;
  tenants: Client<typeof TenantAdminService>;
  apiKeys: Client<typeof ApiKeyAdminService>;
  ops: Client<typeof OpsAdminService>;
  points: Client<typeof PointsAdminService>;
  membership: Client<typeof MembershipAdminService>;
  metrics: Client<typeof MetricsAdminService>;
}

const DEFAULT_TIMEOUT_MS = 10_000;

/** Header naming the caller's tenant (docs/api-conventions.md). */
export const TENANT_HEADER = HEADERS.TENANT;

function transportOf(options: SdkOptions): Transport {
  const {
    baseUrl,
    getToken,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    refresh,
    getUserId,
    tenantId,
    traceparent,
    client,
  } = options;

  // Outermost, so a refresh-on-401 retry stays in the same trace.
  const traceInterceptor: Interceptor = (next) => (req) => {
    if (!req.header.has(TRACEPARENT_HEADER)) {
      req.header.set(TRACEPARENT_HEADER, resolveTraceparent(traceparent));
    }
    return next(req);
  };

  const authInterceptor: Interceptor = (next) => (req) => {
    const token = getToken?.();
    if (token) req.header.set('Authorization', `Bearer ${token}`);
    if (tenantId) req.header.set(TENANT_HEADER, tenantId);
    return next(req);
  };

  // Refresh-on-401: on an Unauthenticated unary call, mint a new access token
  // and retry ONCE. Retrying re-enters authInterceptor, which re-reads the
  // (now refreshed) token — no manual header juggling needed. It must stay
  // before the auth interceptor in the list, so that it wraps it.
  const refreshInterceptor: Interceptor = (next) => async (req) => {
    const caller = getUserId?.();
    try {
      return await next(req);
    } catch (err) {
      const unauth =
        err instanceof ConnectError && err.code === Code.Unauthenticated;
      if (!unauth || req.stream || !refresh) throw err;
      const token = await refresh();
      if (!token || (caller && getUserId?.() !== caller)) throw err;
      return await next(req); // retry once with the refreshed token
    }
  };

  // The Connect protocol has its own HTTP status for the code, so the refusal
  // is read from the error.
  const versionInterceptor: Interceptor = (next) => async (req) => {
    try {
      return await next(req);
    } catch (err) {
      if (parseApiError(err).code === 'CLIENT_TOO_OLD') client?.onTooOld?.();
      throw err;
    }
  };

  return createConnectTransport({
    baseUrl,
    fetch: clientFetch(client),
    useBinaryFormat: true,
    interceptors: [
      ...(client ? [versionInterceptor] : []),
      traceInterceptor,
      ...(refresh ? [refreshInterceptor] : []),
      authInterceptor,
    ],
    defaultTimeoutMs: timeoutMs,
  });
}

export function createSdk(options: SdkOptions): Sdk {
  const transport = transportOf(options);
  return {
    auth: createClient(AuthService, transport),
    users: createClient(UserService, transport),
    analytics: createClient(AnalyticsService, transport),
    tracking: createClient(TrackingService, transport),
  };
}

/** Clients of the admin tier; `options.baseUrl` is the admin RPC endpoint. */
export function createAdminSdk(options: SdkOptions): AdminSdk {
  const transport = transportOf(options);
  return {
    users: createClient(UserAdminService, transport),
    tenants: createClient(TenantAdminService, transport),
    apiKeys: createClient(ApiKeyAdminService, transport),
    ops: createClient(OpsAdminService, transport),
    points: createClient(PointsAdminService, transport),
    membership: createClient(MembershipAdminService, transport),
    metrics: createClient(MetricsAdminService, transport),
  };
}
