import { EVENT_TYPES, topicOf } from '@tropis/contracts-events';
import { defineKey } from '../../../kernel/keyspace';

/** Cached directory record of one tenant (null when unregistered): forTenant(tenantId). */
export const TENANT_RECORD_CACHE = defineKey({
  capability: 'cache',
  module: 'tenant',
  name: 'record',
  version: 'v1',
});

export const TENANT_RECORD_CACHE_TTL_SECONDS = 60;

export const TENANT_TOPIC = topicOf(EVENT_TYPES.TENANT_SUSPENDED);

/** Ends what a suspended tenant's users still have open. */
export const TENANT_CONNECTIONS_SUBSCRIPTION = 'tenant-connections-sub';

/** Authorization resource of the tenant registry (policy/authz.rego). */
export const TENANT_RESOURCE = 'tenant';
