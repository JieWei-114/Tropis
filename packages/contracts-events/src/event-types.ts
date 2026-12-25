/**
 * Event type names (the envelope `type`) of every event the backend
 * publishes. Every type follows `<domain>.<entity>.<past-tense>` (envelope.ts).
 * Those with a contract are also named by the `(tropis.events.v1.event)`
 * option of their message, which the registry checks at load;
 * MESSAGE_PUBLISHED has none.
 */
export const EVENT_TYPES = {
  USER_CREATED: 'identity.user.created',
  USER_UPDATED: 'identity.user.updated',
  USER_DELETED: 'identity.user.deleted',
  USER_ERASED: 'identity.user.erased',
  ANALYTICS_EVENT_RECORDED: 'analytics.event.recorded',
  TRACKING_BATCH_RECEIVED: 'tracking.batch.received',
  AUDIT_ENTRY_RECORDED: 'audit.entry.recorded',
  TENANT_SUSPENDED: 'tenancy.tenant.suspended',
  /** A message whose publisher named no type. */
  MESSAGE_PUBLISHED: 'tropis.message.published',
} as const;

export type EventType = (typeof EVENT_TYPES)[keyof typeof EVENT_TYPES];

export const LEGACY_EVENT_TYPES: Readonly<Record<string, EventType>> =
  Object.freeze({
    'user.created': EVENT_TYPES.USER_CREATED,
    'user.updated': EVENT_TYPES.USER_UPDATED,
    'user.deleted': EVENT_TYPES.USER_DELETED,
  });

/** The current name of an event type, resolving a legacy name to its successor. */
export function canonicalEventType(type: string): string {
  return Object.prototype.hasOwnProperty.call(LEGACY_EVENT_TYPES, type)
    ? LEGACY_EVENT_TYPES[type]
    : type;
}
