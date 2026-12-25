import * as Joi from 'joi';
import { accessEnv } from './env/access.env';
import { adminEnv } from './env/admin.env';
import { apiKeysEnv } from './env/api-keys.env';
import { backgroundEnv } from './env/background.env';
import { domainEnv } from './env/domain.env';
import { httpEnv } from './env/http.env';
import { integrationEnv } from './env/integration.env';
import { internalEnv } from './env/internal.env';
import { messagingEnv } from './env/messaging.env';
import { objectsEnv } from './env/objects.env';
import { olapEnv } from './env/olap.env';
import { processEnv } from './env/process.env';
import { publicEnv } from './env/public.env';
import { realtimeEnv } from './env/realtime.env';
import { redisEnv } from './env/redis.env';
import { rpcEnv } from './env/rpc.env';
import { signInEnv } from './env/sign-in.env';
import { userDataEnv } from './env/user-data.env';
import { warehouseEnv } from './env/warehouse.env';

export { LOCAL_ENVS } from './env/rules';

export const ROLES = [
  'public',
  'admin',
  'internal',
  'realtime',
  'worker',
  'scheduler',
] as const;
export type Role = (typeof ROLES)[number];

/**
 * What each role is configured with. A role validates, and so must be given,
 * only what it uses: a scheduler that had to be handed the SMTP password to
 * boot would leak it when compromised. role-keys.spec.ts walks the imports of
 * each role and fails when this table and the code disagree.
 */
const ROLE_ENV: Record<Role, Joi.SchemaMap> = {
  public: {
    ...processEnv,
    ...redisEnv,
    ...domainEnv,
    ...userDataEnv,
    ...accessEnv,
    ...rpcEnv,
    ...messagingEnv,
    ...httpEnv,
    ...publicEnv,
    ...signInEnv,
    ...apiKeysEnv,
    ...objectsEnv,
    ...olapEnv,
  },
  admin: {
    ...processEnv,
    ...redisEnv,
    ...domainEnv,
    ...userDataEnv,
    ...accessEnv,
    ...rpcEnv,
    ...messagingEnv,
    ...integrationEnv,
    ...adminEnv,
    // Only whether there is one (metrics-export-admin.module.ts).
    WAREHOUSE_ADAPTER: warehouseEnv.WAREHOUSE_ADAPTER,
    ...apiKeysEnv,
    ...objectsEnv,
    ...olapEnv,
  },
  internal: {
    ...processEnv,
    ...redisEnv,
    ...domainEnv,
    ...userDataEnv,
    ...accessEnv,
    ...rpcEnv,
    ...internalEnv,
  },
  realtime: {
    ...processEnv,
    ...redisEnv,
    ...domainEnv,
    ...accessEnv,
    ...httpEnv,
    ...realtimeEnv,
  },
  worker: {
    ...processEnv,
    ...redisEnv,
    ...domainEnv,
    ...userDataEnv,
    ...messagingEnv,
    ...integrationEnv,
    ...backgroundEnv,
    ...objectsEnv,
    ...olapEnv,
    ...warehouseEnv,
  },
  scheduler: { ...processEnv, ...redisEnv },
};

const ALL_ENV: Joi.SchemaMap = Object.fromEntries(
  Object.values(ROLE_ENV).flatMap((env) => Object.entries(env)),
);

/** Every declared key, as one process running every role (`all`) needs it. */
export const envValidationSchema = Joi.object(ALL_ENV);

/**
 * Credentials. A deployed role gets those of its own keys and no other:
 * infra/k8s gives each role its own Secret (role-secrets.spec.ts).
 */
const SECRET_KEYS = [
  'LOG_HASH_KEY',
  'VAULT_TOKEN',
  'VAULT_SECRET_ID',
  'REDIS_PASSWORD',
  'REDIS_STATE_PASSWORD',
  'REDIS_CACHE_PASSWORD',
  'MONGODB_URI',
  'CLICKHOUSE_PASSWORD',
  'JWT_PRIVATE_KEY',
  'AUTH_HMAC_KEY',
  'AUTH_HMAC_KEY_PREVIOUS',
  'API_KEY_SEAL_KEY',
  'API_KEY_SEAL_KEY_PREVIOUS',
  'PULSAR_TOKEN',
  'KEYS_SERVICE_TOKEN',
  'KEYS_ADMIN_TOKEN',
  'KEYS_DATA_TOKEN',
  'USER_DATA_KEY',
  'USER_DATA_KEY_PREVIOUS',
  'TEMPORAL_API_KEY',
  'GOOGLE_CLIENT_SECRET',
  'GITHUB_CLIENT_SECRET',
  'TURNSTILE_SECRET_KEY',
  'S3_ACCESS_KEY',
  'S3_SECRET_KEY',
  'SERVICE_TOKEN',
  'SERVICE_CALLER_TOKENS',
  'POSTGRES_PASSWORD',
  'ELASTICSEARCH_PASSWORD',
  'NEO4J_PASSWORD',
  'SMTP_PASS',
] as const;

function isRole(role: string | undefined): role is Role {
  return (ROLES as readonly (string | undefined)[]).includes(role);
}

/** The keys a role is configured with; every key for `all`. */
export function envKeysOf(role: string | undefined): string[] {
  return Object.keys(isRole(role) ? ROLE_ENV[role] : ALL_ENV);
}

/**
 * The schema of one role. A key of another role is accepted unchecked (one
 * .env serves every role in development) and gets no default. Anything but a
 * single role, a typo included, gets the full schema, which refuses the typo.
 */
export function envSchemaFor(role: string | undefined): Joi.ObjectSchema {
  if (!isRole(role)) return envValidationSchema;
  const own = ROLE_ENV[role];
  return Joi.object(
    Object.fromEntries(
      Object.keys(ALL_ENV).map((key) => [key, own[key] ?? Joi.any()]),
    ),
  );
}

/** Credentials in `env` that `role` has no use for. */
export function needlessSecrets(
  role: string | undefined,
  env: NodeJS.ProcessEnv,
): string[] {
  const own = new Set(envKeysOf(role));
  return SECRET_KEYS.filter((key) => env[key] && !own.has(key));
}
