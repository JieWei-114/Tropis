/**
 * The domain types both facades (api.ts, admin.ts) speak, in a file of their
 * own so neither has to import the other for them.
 *
 * Fields that go through unchanged are picked from the generated messages, so
 * renaming or retyping one in a proto fails the build here instead of
 * drifting apart. Written out are only those the facade changes: a narrower
 * type, or a Timestamp as epoch ms or ISO 8601. field-coverage.test.ts fails for
 * a field a proto gets and the facade does not hand on.
 */
import { timestampDate, type Timestamp } from '@bufbuild/protobuf/wkt';
import type {
  EventResponse,
  EventStat,
  MinutelyStat as MinutelyStatMessage,
  StatsResponse,
} from './gen/analytics/v1/analytics_pb';
import type {
  DailyUnique,
  EventCount,
  FunnelStep,
  PageCount,
  RecentTrackEvent,
} from './gen/tracking/v1/tracking_pb';
import type { CurrentUserResponse } from './gen/auth/v1/auth_pb';
import type { UserPoint as UserPointMessage } from './gen/user/admin/v1/user_admin_pb';
import type { UserResponse } from './gen/user/v1/user_pb';

/** A Timestamp as this SDK hands out moments of a record: ISO 8601, or null. */
export const isoTime = (time: Timestamp | undefined): string | null =>
  time ? timestampDate(time).toISOString() : null;

export interface User extends Pick<
  UserResponse,
  'id' | 'name' | 'email' | 'age' | 'loginCount'
> {
  status: 'active' | 'inactive';
  /** admin | editor | viewer | member | operator */
  roles: string[];
  /** ISO 8601; null when the server does not know it. */
  createdAt: string | null;
  updatedAt: string | null;
}

export interface AnalyticsEvent extends Pick<
  EventResponse,
  'eventId' | 'eventType' | 'userId'
> {
  metadata: Record<string, unknown>;
  timestamp: number;
}

/** One page of events, newest first (AIP-158). */
export interface EventPage {
  events: AnalyticsEvent[];
  /** Pass as `pageToken` to read the next page; empty on the last page. */
  nextPageToken: string;
}

export interface ListEventsOptions {
  /** Maximum events per page (at most 500); the server default when omitted. */
  pageSize?: number;
  /** `nextPageToken` of the previous page; omit for the first page. */
  pageToken?: string;
  /** Only events of this type. */
  eventType?: EventType;
  /** Only events of this user. */
  userId?: string;
}

/**
 * A user as a point on a plane, close to those with a similar profile. `x`
 * and `y` are in [-1, 1]; only the distances between points mean something.
 */
export interface UserPoint extends Pick<
  UserPointMessage,
  'userId' | 'name' | 'x' | 'y'
> {
  status: 'active' | 'inactive';
}

export interface EventTypeStat extends Pick<EventStat, 'eventType' | 'count'> {
  lastSeen: number;
}

export interface AnalyticsStats extends Pick<
  StatsResponse,
  'totalEvents' | 'fromCache'
> {
  byType: EventTypeStat[];
  cachedAt: number;
}

export interface MinutelyStat extends Pick<
  MinutelyStatMessage,
  'eventType' | 'count'
> {
  windowMs: number;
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

export type TrackingPageCount = Pick<PageCount, 'page' | 'count'>;
export type TrackingEventCount = Pick<EventCount, 'eventName' | 'count'>;
/** `day` is YYYY-MM-DD. */
export type TrackingDailyUnique = Pick<DailyUnique, 'day' | 'uniques'>;
export type TrackingFunnelStep = Pick<FunnelStep, 'step' | 'users'>;

export interface TrackingRecentEvent extends Pick<
  RecentTrackEvent,
  'eventId' | 'eventName' | 'anonymousId' | 'userId' | 'sessionId' | 'page'
> {
  props: Record<string, unknown>;
  timestamp: number;
}

export interface TrackingInsights {
  topPages: TrackingPageCount[];
  eventsByName: TrackingEventCount[];
  dailyUniques: TrackingDailyUnique[];
  recent: TrackingRecentEvent[];
  funnel: TrackingFunnelStep[];
}

/** The signed-in user (AuthService.GetCurrentUser). */
export type CurrentUser = Pick<
  CurrentUserResponse,
  'userId' | 'email' | 'roles' | 'permissions' | 'featuresOff'
>;
