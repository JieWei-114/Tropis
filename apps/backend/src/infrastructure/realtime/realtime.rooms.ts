import {
  escapeKeyId,
  isTenantId,
  InvalidTenantIdError,
  resolveKeyspaceSettings,
  type KeyspaceSettings,
  type TenantId,
} from '../../kernel/keyspace';

function tenantScope(tenantId: TenantId): string {
  if (!isTenantId(tenantId)) throw new InvalidTenantIdError(tenantId);
  return `t.${escapeKeyId(tenantId)}`;
}

/** Room of every connection of one tenant: `t.<tenantId>`. */
export const tenantRoom = (tenantId: TenantId): string => tenantScope(tenantId);

/** Room of one user's connections: `t.<tenantId>:user:<userId>`. */
export const userRoom = (tenantId: TenantId, userId: string): string =>
  `${tenantScope(tenantId)}:user:${escapeKeyId(userId)}`;

/**
 * Room of the connections whose user holds `role` in the tenant:
 * `t.<tenantId>:role:<role>`. For pushes only some members may see.
 */
export const roleRoom = (tenantId: TenantId, role: string): string =>
  `${tenantScope(tenantId)}:role:${escapeKeyId(role)}`;

/** The rooms a signed-in user listens to: the tenant, their own, their roles'. */
export const roomsOf = (user: {
  tenantId: TenantId;
  userId: string;
  roles: readonly string[];
}): string[] => [
  tenantRoom(user.tenantId),
  userRoom(user.tenantId, user.userId),
  ...user.roles.map((role) => roleRoom(user.tenantId, role)),
];

/**
 * Redis names of the realtime capability, under the keyspace's app and env, so
 * two deployments sharing one Redis never deliver to each other's clients:
 * `{app}:{env}:{scope}:realtime:{name}:v1[:{id}]`.
 */
export function realtimeKeys(
  settings: KeyspaceSettings = resolveKeyspaceSettings(),
) {
  const key = (scope: string, name: string, id?: string) =>
    [settings.app, settings.env, scope, 'realtime', name, 'v1']
      .concat(id === undefined ? [] : escapeKeyId(id))
      .join(':');
  return {
    /**
     * Stream of one tenant's latest events, and the name of the sharded
     * pub/sub channel announcing them: one name, so on a Redis Cluster both
     * are on the same shard, as a script touching the two needs.
     */
    feed: (tenantId: TenantId) => key(tenantScope(tenantId), 'feed'),
    /** Pub/sub channel of presence changes. */
    presenceChannel: key('global', 'presence'),
    /** Pub/sub channel of tenants whose connections end. */
    disconnectChannel: key('global', 'disconnect'),
    /** Hash of one user's connections. */
    connections: (tenantId: TenantId, userId: string) =>
      key(tenantScope(tenantId), 'connections', userId),
    /** Sorted sets of the users online, by when they stop counting. */
    active: (tenantId: TenantId) => key(tenantScope(tenantId), 'active'),
    away: (tenantId: TenantId) => key(tenantScope(tenantId), 'away'),
  };
}
export type RealtimeKeys = ReturnType<typeof realtimeKeys>;
