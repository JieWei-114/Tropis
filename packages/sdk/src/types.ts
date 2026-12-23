/**
 * The domain types both facades (api.ts, admin.ts) speak, in a file of their
 * own so neither has to import the other for them.
 */

export interface User {
  id: string;
  name: string;
  email: string;
  age: number;
  status: 'active' | 'inactive';
  loginCount: number;
  /** admin | editor | viewer | member | operator */
  roles: string[];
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
export const PATCHABLE = [
  'name',
  'email',
  'password',
  'age',
  'status',
] as const;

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
