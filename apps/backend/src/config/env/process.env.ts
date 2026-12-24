import * as Joi from 'joi';
import { WORKER_PROFILES } from '../../kernel/observability/service-info';
import { DEV_SECRETS } from '../dev-secrets.constants';
import { connection, inProduction, devSecretMessage } from './rules';

/**
 * Every role: the process itself, its telemetry, its keyspace and where its secrets come from.
 *
 * Order matters in these files: a condition nested in another (inProduction,
 * connection) sees the default and the parsed value of the key it names only
 * when that key is declared above. ALLOW_DEV_SECRETS is therefore first here,
 * and each *_ADAPTER is above the settings that depend on it.
 */
export const processEnv = {
  // Production refuses the secret values committed to this repository
  // (dev-secrets.constants.ts) unless this is set: the dev and local-kind
  // overlays only, never staging or prod.
  ALLOW_DEV_SECRETS: Joi.boolean().default(false),
  // Required: with no default, a pod that forgot it would run as development
  // (Swagger, reflection, insecure cookies, local fallbacks).
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .required()
    .messages({
      'any.required': 'NODE_ENV is required: development, test or production',
    }),
  SERVICE_ROLE: Joi.string()
    .valid(
      'all',
      'public',
      'admin',
      'internal',
      'realtime',
      'worker',
      'scheduler',
    )
    .optional(),
  // What one worker process runs: `all`, or only the outbox relay, the event
  // consumers, the job workers or the workflow workers. Kubernetes runs one
  // Deployment for each; the other roles ignore it.
  WORKER_PROFILE: Joi.string()
    .valid('all', ...WORKER_PROFILES)
    .default('all'),
  SERVICE_VERSION: Joi.string().optional().allow(''),
  // Ops listener on every role: /livez, /readyz, /metrics. Never exposed
  // through the ingress.
  OPS_PORT: Joi.number().integer().min(0).max(65535).default(9464),
  // Read raw by roles/shared/bootstrap.ts before configuration loads (it
  // warns on an invalid value and uses its default); validated here too, so
  // a typo still stops the boot that reaches validation.
  // Hard deadline of a whole shutdown (default 55 s worker, 20 s others).
  SHUTDOWN_TIMEOUT_MS: Joi.number().integer().min(1).optional(),
  // Longest a boot may take before the process exits (default 150 s).
  BOOT_TIMEOUT_MS: Joi.number().integer().min(1).optional(),
  LOG_LEVEL: Joi.string()
    .valid('trace', 'debug', 'info', 'warn', 'error')
    .default('info'),
  // `json` writes one JSON record per line outside production too (read
  // before configuration loads, from the environment only).
  LOG_FORMAT: Joi.string().optional().allow(''),

  // Key of the email hashes in logs (redaction.ts hashEmail), at least 32
  // characters; required in production, where a committed value is refused.
  // Changing it changes every hash, so a log search spans one key.
  LOG_HASH_KEY: inProduction(
    Joi.string().min(32).allow('').optional(),
    Joi.string()
      .min(32)
      .required()
      .invalid(...DEV_SECRETS.LOG_HASH_KEY)
      .messages({
        'any.required':
          'LOG_HASH_KEY is required in production: the key of the email hashes in logs (at least 32 characters)',
        'any.invalid': devSecretMessage('LOG_HASH_KEY'),
      }),
  ),
  // Keyspace (src/kernel/keyspace) — the {app}:{env} prefix of every cache,
  // kv, lock, ratelimit and dedup key. KEYSPACE_ENV defaults to NODE_ENV.
  KEYSPACE_APP: Joi.string()
    .pattern(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/)
    .default('tropis'),
  // Required outside development and test: two deployments that share a
  // Redis must not share a prefix, and NODE_ENV (production for staging and
  // prod alike) cannot tell them apart.
  KEYSPACE_ENV: connection(
    Joi.string().pattern(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/),
    Joi.ref('NODE_ENV'),
    "this deployment's name in lower-case kebab-case, e.g. staging",
  ),
  // `env` (the default) reads secrets from the environment only.
  // `vault` adds SecretsPort on Vault (dynamic credentials) and, in
  // development only, fills unset keys from Vault KV (vault-env-loader.ts);
  // production's static secrets come from External Secrets Operator.
  SECRETS_ADAPTER: Joi.string().valid('vault', 'env').default('env'),
  // Vault (SECRETS_ADAPTER=vault). Authentication: VAULT_ROLE_ID +
  // VAULT_SECRET_ID (AppRole), else VAULT_TOKEN. Read before validation,
  // from the environment only.
  VAULT_ADDR: Joi.string().uri().optional().allow(''),
  VAULT_TOKEN: Joi.string().optional().allow(''),
  VAULT_ROLE_ID: Joi.string().optional().allow(''),
  VAULT_SECRET_ID: Joi.string().optional().allow(''),
  VAULT_SECRET_PATH: Joi.string().default('secret/data/tropis'),

  // Mutual TLS (connections/tls.ts): a directory with tls.crt, tls.key and
  // ca.crt, as cert-manager writes them. Set, every datastore connection that
  // speaks TLS shows this certificate, and the internal RPC listener takes
  // calls over TLS only, from callers whose certificate that CA signed.
  MTLS_DIR: Joi.string().optional().allow(''),

  // OpenTelemetry
  OTEL_SERVICE_NAME: Joi.string().default('tropis-backend'),
  // Read by the SDK itself (tracing.ts), before this validation runs. The
  // generic endpoint is a BASE URL: the exporter appends /v1/traces, so a
  // value that already ends in it would export to /v1/traces/v1/traces.
  OTEL_EXPORTER_OTLP_ENDPOINT: Joi.string()
    .uri()
    .pattern(/\/v1\/traces\/?$/, { invert: true })
    .optional()
    .messages({
      'string.pattern.invert.base':
        'OTEL_EXPORTER_OTLP_ENDPOINT is a base URL (the exporter appends /v1/traces); put a full traces URL in OTEL_EXPORTER_OTLP_TRACES_ENDPOINT',
    }),
  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: Joi.string().uri().optional(),
  // always_on in production (overlays/prod): the collector decides what is
  // kept. An unsampled request keeps its trace id, so its logs still join up.
  OTEL_TRACES_SAMPLER: Joi.string()
    .valid(
      'always_on',
      'always_off',
      'traceidratio',
      'parentbased_always_on',
      'parentbased_always_off',
      'parentbased_traceidratio',
    )
    .optional(),
  OTEL_TRACES_SAMPLER_ARG: Joi.number().min(0).max(1).optional(),
} satisfies Joi.SchemaMap;
