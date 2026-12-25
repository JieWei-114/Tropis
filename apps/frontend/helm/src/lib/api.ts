/**
 * App-wide @tropis/sdk singleton.
 *
 * Constructs the typed SDK once with the validated env config and re-exports
 * its function surface so no caller has to build a client or pass a token.
 * The SDK keeps the access token in memory. In a browser the refresh token
 * is an httpOnly cookie and helm stores nothing auth-related; in a native
 * shell it lives in OS secure storage (lib/native.ts).
 */

import { createApi } from '@tropis/sdk';
import { client } from './appUpdate';
import { env } from './env';
import {
  nativeShell,
  onOAuthCallback,
  openInSystemBrowser,
  pkceStore,
  secureTokenStore,
} from './native';

const shell = nativeShell();

export const api = createApi({
  rpcBaseUrl: env.VITE_RPC_URL,
  adminRpcBaseUrl: env.VITE_ADMIN_RPC_URL,
  restBaseUrl: env.VITE_API_BASE_URL,
  tenantId: env.VITE_TENANT_ID,
  secureTokenStore: shell ? secureTokenStore(shell) : undefined,
  pkceStore: shell ? pkceStore(shell) : undefined,
  client,
});

/**
 * Goes to an OAuth start URL: the page navigates there in a browser (resolves
 * true), the system browser opens it in a native shell (resolves false).
 */
export async function openOAuthStart(url: string): Promise<boolean> {
  if (!shell) {
    window.location.assign(url);
    return true;
  }
  await openInSystemBrowser(shell, url);
  return false;
}

/**
 * Native shells: calls `onCode` for every OAuth callback deep link; a no-op
 * in a browser, where the provider redirects to /auth/callback itself.
 */
export function onNativeOAuthCallback(
  onCode: (code: string) => void,
): () => void {
  return shell ? onOAuthCallback(shell, onCode) : () => undefined;
}

// The session's access token (memory only, lives in the client)
export const { getToken, getUserId, setToken, onTokenChange } = api.session;

// Domain types
export type {
  User,
  AnalyticsEvent,
  EventTypeStat,
  AnalyticsStats,
  MinutelyStat,
  CreateUserPayload,
  ReplaceUserPayload,
  PatchUserPayload,
  EventType,
  Stack,
  StackCapability,
  AuditEntry,
  AuditPage,
  DeadJob,
  DeadJobs,
  DeadMessage,
  DeadMessages,
  ListAuditOptions,
  RedriveMessagesPayload,
  OAuthProvider,
  OnboardingWorkflow,
  OnboardingWorkflows,
  UserPage,
  UserPoint,
  ExportMetric,
  InvitationChain,
  Member,
  MemberPage,
  MovePointsPayload,
  PointsAccount,
  PointsEntry,
  PointsEntryPage,
  PointsReason,
} from '@tropis/sdk';
export { EXPORT_METRICS, POINTS_REASONS } from '@tropis/sdk';

// Auth
export const login = api.login;
export const restoreSession = api.restoreSession;
export const startOAuthSignIn = api.startOAuthSignIn;
export const completeOAuthSignIn = api.completeOAuthSignIn;
export const logout = api.logout;
export const fetchCurrentUser = api.fetchCurrentUser;
export const recordTrackingConsent = api.recordTrackingConsent;

// Own account
export const signUp = api.signUp;
export const uploadAvatar = api.uploadAvatar;
export const avatarUrl = api.avatarUrl;

// Admin tier: the people of the tenant, and what the stack runs on
export const listUsers = api.admin.listUsers;
export const createUser = api.admin.createUser;
export const updateUser = api.admin.updateUser;
export const deleteUser = api.admin.deleteUser;
export const searchUsers = api.admin.searchUsers;
export const findSimilarUsers = api.admin.findSimilarUsers;
export const listUserPoints = api.admin.listUserPoints;
export const setUserRoles = api.admin.setUserRoles;
export const listOnboardingWorkflows = api.admin.listOnboardingWorkflows;
export const watchOnboarding = api.admin.watchOnboarding;
export const getStack = api.admin.getStack;
export const getUser = api.admin.getUser;

// Admin tier: work that failed for good, and who did what
export const listDeadMessages = api.admin.listDeadMessages;
export const redriveMessages = api.admin.redriveMessages;
export const listDeadJobs = api.admin.listDeadJobs;
export const redriveJob = api.admin.redriveJob;
export const listAuditEntries = api.admin.listAuditEntries;

// Admin tier: product metrics as a file
export const createMetricsExport = api.admin.createMetricsExport;
export const getMetricsExport = api.admin.getMetricsExport;

// Admin tier: who invited whom
export const listMembers = api.admin.listMembers;
export const getInvitationChain = api.admin.getInvitationChain;

// Admin tier: the points ledger
export const getPointsAccount = api.admin.getPointsAccount;
export const listPointsEntries = api.admin.listPointsEntries;
export const grantPoints = api.admin.grantPoints;
export const spendPoints = api.admin.spendPoints;
export const reversePointsEntry = api.admin.reversePointsEntry;

// Analytics
export const fireEvent = api.fireEvent;
export const fetchStats = api.fetchStats;
export const fetchRecent = api.fetchRecent;
export const fetchMinutelyStats = api.fetchMinutelyStats;
export const listEvents = api.listEvents;
