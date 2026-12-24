import { ERROR_CODES } from '@tropis/contracts-errors';
import { EVENT_TYPES, USER_EVENTS_TOPIC } from '@tropis/contracts-events';
import { defineKey } from '../../../kernel/keyspace';

export const USER_ERROR_CODES = {
  NOT_FOUND: ERROR_CODES.USER_NOT_FOUND,
  ALREADY_EXISTS: ERROR_CODES.USER_ALREADY_EXISTS,
  LAST_ADMIN: ERROR_CODES.USER_LAST_ADMIN,
} as const;

/** The user events contract lives in @tropis/shared (events/user-events.ts). */
export const USER_EVENTS = {
  CREATED: EVENT_TYPES.USER_CREATED,
  UPDATED: EVENT_TYPES.USER_UPDATED,
  DELETED: EVENT_TYPES.USER_DELETED,
  ERASED: EVENT_TYPES.USER_ERASED,
} as const;

export const USER_TOPIC = USER_EVENTS_TOPIC;

/** Authorization resource (policy/authz.rego): any user of the tenant. */
export const USER_RESOURCE = 'user';

/** The caller's own user record. */
export const ACCOUNT_RESOURCE = 'account';

/** A user's picture: their own, or anyone's for an admin. */
export const AVATAR_RESOURCE = 'avatar';

export const USER_SUBSCRIPTION = 'user-processor-sub';

/** Read cache of one user's public profile: forTenant(tenantId, userId). */
export const USER_PROFILE_CACHE = defineKey({
  capability: 'cache',
  module: 'user',
  name: 'profile',
  version: 'v1',
});

export const USER_PROFILE_CACHE_TTL_SECONDS = 300;

/**
 * Consumer dedup, one mark per effect and event: global(effect, eventId). The
 * event id is the outbox event id (envelope `id`), unique across tenants.
 */
export const USER_EVENT_SEEN = defineKey({
  capability: 'dedup',
  module: 'user',
  name: 'event-seen',
  version: 'v1',
});

/** Self sign-ups per client address, across tenants: global(ip). */
export const SIGNUP_IP_RATE_LIMIT = defineKey({
  capability: 'ratelimit',
  module: 'user',
  name: 'signup-ip',
  version: 'v1',
});

/** Self sign-ups per tenant: forTenant(tenantId). */
export const SIGNUP_TENANT_RATE_LIMIT = defineKey({
  capability: 'ratelimit',
  module: 'user',
  name: 'signup-tenant',
  version: 'v1',
});
