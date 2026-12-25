// @tropis/sdk — typed client SDK generated from the v1 protos.
//
// Entry points of their own, so an app ships only what it uses:
//   @tropis/sdk/realtime  the event stream and presence
//   @tropis/sdk/tracking  the user-behavior tracker
//   @tropis/sdk/server    request signing; never in a browser

// Typed RPC clients (Connect protocol)
export {
  createSdk,
  createAdminSdk,
  TENANT_HEADER,
  type Sdk,
  type SdkOptions,
  type AdminSdk,
} from './client/index';

// High-level API facade
export type { ClientIdentity } from './client-version';
export { createApi, type Api, type ApiWithAdmin, type ApiOptions } from './api';
export type {
  User,
  AnalyticsEvent,
  EventTypeStat,
  AnalyticsStats,
  MinutelyStat,
  EventPage,
  ListEventsOptions,
  UserPoint,
  CreateUserPayload,
  ReplaceUserPayload,
  PatchUserPayload,
  EventType,
  TrackingInsights,
  TrackingPageCount,
  TrackingEventCount,
  TrackingDailyUnique,
  TrackingRecentEvent,
  TrackingFunnelStep,
  UserPage,
  ListUsersOptions,
} from './types';

// Admin facade (the admin tier)
export {
  createAdminApi,
  EXPORT_METRICS,
  POINTS_REASONS,
  type AdminApi,
  type AuditEntry,
  type AuditPage,
  type DeadJob,
  type DeadJobs,
  type DeadMessage,
  type DeadMessages,
  type InvitationChain,
  type ListAuditOptions,
  type ListMembersOptions,
  type Member,
  type MemberPage,
  type ExportMetric,
  type MetricsExport,
  type MetricsExportPayload,
  type MovePointsPayload,
  type OnboardingWorkflow,
  type OnboardingWorkflows,
  type PointsAccount,
  type PointsEntry,
  type PointsEntryPage,
  type PointsReason,
  type RedriveMessagesPayload,
  type Stack,
  type StackCapability,
} from './admin';

// REST helpers
export {
  createRestClient,
  type RestClient,
  type RestOptions,
  type RequestOptions,
  type AccessTokenResponse,
  type OAuthProvider,
  type HealthStatus,
} from './rest/index';

// Errors
export {
  parseApiError,
  readApiError,
  isProblemBody,
  ApiRequestError,
  NetworkError,
  SecureStoreError,
  ERROR_DOMAIN,
  type ApiError,
  type FieldError,
  type ProblemDetails,
} from './errors/index';
export { Code, ConnectError } from '@connectrpc/connect';

// The session of a client (`api.session`): the access token, in memory only,
// and its refresh. The refresh token is an httpOnly cookie, or in the
// SecureTokenStore of a native shell.
export type { Session } from './auth/session';
export type { TokenListener, TokenStore } from './auth/token';
export type { RefreshOutcome, SessionRefresher } from './auth/refresh';
export type { SecureTokenStore } from './auth/session-store';
export {
  OAUTH_VERIFIER_KEY,
  createCodeVerifier,
  codeChallenge,
} from './auth/pkce';

// W3C Trace Context
export {
  TRACEPARENT_HEADER,
  generateTraceparent,
  isValidTraceparent,
  type TraceparentProvider,
} from './trace/index';

// Raw generated types (namespaced — EmptyRequest etc. exist in several packages)
export * as authv1 from './gen/auth/v1/auth_pb';
export * as userv1 from './gen/user/v1/user_pb';
export * as useradminv1 from './gen/user/admin/v1/user_admin_pb';
export * as tenantadminv1 from './gen/tenant/admin/v1/tenant_admin_pb';
export * as apikeyadminv1 from './gen/apikey/admin/v1/api_key_admin_pb';
export * as opsadminv1 from './gen/ops/admin/v1/ops_admin_pb';
export * as analyticsv1 from './gen/analytics/v1/analytics_pb';
export * as trackingv1 from './gen/tracking/v1/tracking_pb';
export * as healthv1 from './gen/health/v1/health_pb';
