import * as Joi from 'joi';
import { DEV_SECRETS } from '../dev-secrets.constants';

export const TENANT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

/** NODE_ENV values whose connection defaults point at the local stack. */
export const LOCAL_ENVS = ['development', 'test'] as const;

/**
 * A connection setting or credential. Development and test fall back to
 * the local stack (`local`); any other NODE_ENV must set it, so a deployed
 * pod never connects to localhost, or with a committed credential, because
 * a key was left out. `usedWhen` limits that to deployments whose adapter
 * selection needs the key; one that does not may leave it out (`unused`) or
 * empty, as a Secret does that lists every key.
 * `shape` is what the error message asks for.
 */
export function connection(
  schema: Joi.Schema,
  local: Joi.Reference | string,
  shape: string,
  usedWhen?: { key: string; is: Joi.SchemaLike },
  unused?: string,
): Joi.AlternativesSchema {
  const required = schema.required().messages({
    'any.required': `{{#label}} is required outside development and test: ${shape}`,
  });
  const optional =
    unused === undefined ? schema.optional().allow('') : schema.default(unused);
  return Joi.when('NODE_ENV', {
    is: Joi.valid(...LOCAL_ENVS),
    then: schema.default(local),
    otherwise: usedWhen
      ? Joi.when(usedWhen.key, {
          is: usedWhen.is,
          then: required,
          otherwise: optional,
        })
      : required,
  });
}

export const devSecretMessage = (key: string) =>
  `${key} is a development placeholder committed to the repository; set a real secret (ALLOW_DEV_SECRETS=true accepts it on a throwaway dev cluster only)`;

/**
 * `strict` when NODE_ENV=production, unless the deployment opts in as a dev
 * cluster with ALLOW_DEV_SECRETS=true; `schema` otherwise.
 */
export function inProduction(
  schema: Joi.Schema,
  strict: Joi.Schema,
): Joi.AlternativesSchema {
  return Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.when('ALLOW_DEV_SECRETS', {
      is: true,
      then: schema,
      otherwise: strict,
    }),
    otherwise: schema,
  });
}

/**
 * A secret that must not be one of the repository's development placeholders
 * (dev-secrets.constants.ts) in production.
 */
export function notCommitted(
  schema: Joi.StringSchema,
  key: keyof typeof DEV_SECRETS,
): Joi.AlternativesSchema {
  return inProduction(
    schema,
    schema
      .invalid(...DEV_SECRETS[key])
      .messages({ 'any.invalid': devSecretMessage(key) }),
  );
}

export const KEY_32_BYTES = Joi.string().pattern(
  /^[A-Za-z0-9_-]{43}$/,
  '32 bytes, base64url',
);
export const ED25519_KEYS = Joi.string().pattern(
  /^[A-Za-z0-9_-]{43}(\s*,\s*[A-Za-z0-9_-]{43})*$/,
  'comma-separated 32-byte keys, base64url',
);

/** Who holds the private keys (access.env.ts). */
export const KEYS_ADAPTER = Joi.string()
  .valid('local', 'native')
  .default('local');

/** What a role sends the keys service; needed with KEYS_ADAPTER=native. */
export function keysToken(
  key: 'KEYS_SERVICE_TOKEN' | 'KEYS_ADMIN_TOKEN' | 'KEYS_DATA_TOKEN',
): Joi.AlternativesSchema {
  return Joi.when('KEYS_ADAPTER', {
    is: 'native',
    then: notCommitted(Joi.string().min(32).required(), key),
    otherwise: Joi.string().allow('').optional(),
  });
}

/**
 * A secret this process needs while it holds the keys itself: with
 * KEYS_ADAPTER=native the keys service does.
 */
export function whereHeld(
  schema: Joi.StringSchema,
  key: keyof typeof DEV_SECRETS,
): Joi.AlternativesSchema {
  return Joi.when('KEYS_ADAPTER', {
    is: 'native',
    then: schema.allow('').optional(),
    otherwise: notCommitted(schema.required(), key),
  });
}
