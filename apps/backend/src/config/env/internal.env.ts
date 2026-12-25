import * as Joi from 'joi';
import { DEV_SECRETS } from '../dev-secrets.constants';
import {
  inProduction,
  notCommitted,
  devSecretMessage,
  TENANT_ID_PATTERN,
} from './rules';

/** A caller name in SERVICE_CALLER_TOKENS: a service name as logged. */
const SERVICE_CALLER_NAME = /^[a-z][a-z0-9-]{0,62}$/;

/** `<service>/<Method>`, or `<service>/*` for every method of a service. */
const RPC_METHOD_PATTERN = /^[a-z0-9_.]+\.[A-Za-z0-9]+\/([A-Za-z0-9]+|\*)$/;

/** One SERVICE_CALLER_TOKENS entry: its tenants and its methods. */
const SERVICE_CALLER_ENTRY = Joi.object({
  token: Joi.string().min(32).required(),
  tenants: Joi.alternatives(
    Joi.string().valid('*'),
    Joi.array().items(Joi.string().pattern(TENANT_ID_PATTERN)).min(1).unique(),
  ).required(),
  methods: Joi.array()
    .items(Joi.string().pattern(RPC_METHOD_PATTERN))
    .min(1)
    .unique()
    .required(),
});

/**
 * The SERVICE_CALLER_TOKENS JSON map, one entry per internal caller:
 * `{"<caller>": {"token": "<token>", "tenants": ["<tenant>", ...] | "*",
 * "methods": ["<service>/<Method>", ...]}}`.
 * Tokens are at least 32 characters and distinct; in production none may be
 * a committed placeholder, and every caller must list its tenants and methods:
 * the `"<caller>": "<token>"` form (any tenant, any method) is accepted only outside
 * production.
 */
function serviceCallerTokensSchema(production: boolean): Joi.StringSchema {
  return Joi.string()
    .allow('')
    .default('')
    .custom((value: string, helpers) => {
      if (!value) return value;
      let parsed: unknown;
      try {
        parsed = JSON.parse(value);
      } catch {
        return helpers.error('serviceCallers.shape');
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return helpers.error('serviceCallers.shape');
      }
      const entries = Object.entries(parsed as Record<string, unknown>);
      const valid = entries.every(
        ([name, entry]) =>
          SERVICE_CALLER_NAME.test(name) &&
          (typeof entry === 'string'
            ? entry.length >= 32
            : !SERVICE_CALLER_ENTRY.validate(entry).error),
      );
      if (!valid) return helpers.error('serviceCallers.shape');
      if (production && entries.some(([, e]) => typeof e === 'string')) {
        return helpers.error('serviceCallers.unbound');
      }
      const tokens = entries.map(([, entry]) =>
        typeof entry === 'string' ? entry : (entry as { token: string }).token,
      );
      if (new Set(tokens).size !== tokens.length) {
        return helpers.error('serviceCallers.duplicate');
      }
      const committed: readonly string[] = DEV_SECRETS.SERVICE_TOKEN;
      if (production && tokens.some((t) => committed.includes(t))) {
        return helpers.error('serviceCallers.devSecret');
      }
      return value;
    }, 'service caller token map validation')
    .messages({
      // No braces in these messages: Joi reads {...} as a template variable.
      'serviceCallers.shape':
        'SERVICE_CALLER_TOKENS must be a JSON object mapping each caller name (lower-case kebab-case) to an object with "token" (at least 32 characters, distinct), "tenants" (a list of tenant ids, or "*") and "methods" (a list of "<service>/<Method>" or "<service>/*")',
      'serviceCallers.unbound':
        'SERVICE_CALLER_TOKENS gives a caller only a token, which may call anything for any tenant; in production give each caller an object with "token", "tenants" (a list of tenant ids; "*" only for a caller that works across tenants) and "methods"',
      'serviceCallers.duplicate':
        'SERVICE_CALLER_TOKENS gives two callers the same token; each caller needs its own',
      'serviceCallers.devSecret': devSecretMessage('SERVICE_CALLER_TOKENS'),
    });
}

/** The internal RPC tier and its callers. */
export const internalEnv = {
  // Internal RPC tier listener (tropis.<domain>.internal.v1) — separate port so
  // exposure is decided at the network layer; ClusterIP-only in production.
  RPC_INTERNAL_PORT: Joi.number().default(50061),

  // The internal tier's single accepted caller (`shared`) while
  // SERVICE_CALLER_TOKENS is empty (docs/api-conventions.md). A role that
  // opens the internal listener refuses to start with neither set.
  // Mutual TLS besides the token: MTLS_DIR.
  SERVICE_TOKEN: notCommitted(
    Joi.string().allow('').default(''),
    'SERVICE_TOKEN',
  ),
  // Internal tier callers, one token and one tenant list each
  // (serviceCallerTokensSchema), so the access log names the caller, one
  // caller is revoked alone and none reads a tenant outside its list. When
  // set, the internal tier accepts only these (not SERVICE_TOKEN).
  SERVICE_CALLER_TOKENS: inProduction(
    serviceCallerTokensSchema(false),
    serviceCallerTokensSchema(true),
  ),
} satisfies Joi.SchemaMap;
