/**
 * Realtime pushes: the WebSocket contract between the backend (which emits)
 * and the SDK (which receives). One list of names and one payload shape per
 * name, here, so the two sides cannot drift; the SDK checks every push
 * against its shape (`isRealtimePayload`) before an app sees it.
 *
 * These are UI signals, not domain events: a push says "this changed", and
 * the client refetches what it shows from the API.
 */

export const REALTIME_EVENTS = {
  /** A user joined the tenant; sent to admins. */
  USER_CREATED: 'user.created',
  /** The receiving user's own account changed; sent to that user only. */
  USER_UPDATED: 'user.updated',
  /** A message for the receiving user, e.g. an onboarding follow-up. */
  NOTIFICATION: 'notification',
  /** An analytics event was stored; the payload is the event. */
  ANALYTICS_EVENT: 'analytics.event',
  /** A batch of behaviour events landed; dashboards refetch insights. */
  TRACKING_EVENT: 'tracking.event',
} as const;

export type RealtimeEventName =
  (typeof REALTIME_EVENTS)[keyof typeof REALTIME_EVENTS];

export interface RealtimePayloads {
  'user.created': { userId: string; name: string };
  'user.updated': { userId: string };
  notification: { message: string };
  'analytics.event': {
    eventId: string;
    eventType: string;
    userId: string;
    metadata: Record<string, unknown>;
    timestamp: number;
  };
  'tracking.event': { count: number; at: number };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: Record<string, unknown>, k: string) => typeof v[k] === 'string';
const num = (v: Record<string, unknown>, k: string) => typeof v[k] === 'number';

const CHECKS: {
  [N in RealtimeEventName]: (v: Record<string, unknown>) => boolean;
} = {
  'user.created': (v) => str(v, 'userId') && str(v, 'name'),
  'user.updated': (v) => str(v, 'userId'),
  notification: (v) => str(v, 'message'),
  'analytics.event': (v) =>
    str(v, 'eventId') &&
    str(v, 'eventType') &&
    str(v, 'userId') &&
    num(v, 'timestamp') &&
    isRecord(v.metadata),
  'tracking.event': (v) => num(v, 'count') && num(v, 'at'),
};

/** Whether `data` has the shape the contract gives the push `name`. */
export function isRealtimePayload<N extends RealtimeEventName>(
  name: N,
  data: unknown,
): data is RealtimePayloads[N] {
  return isRecord(data) && CHECKS[name](data);
}
