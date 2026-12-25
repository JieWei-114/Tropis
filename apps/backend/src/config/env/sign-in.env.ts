import * as Joi from 'joi';
import {
  DEFAULT_NATIVE_OAUTH_REDIRECT,
  isNativeCallbackUrl,
  nativeOAuthRedirectList,
} from '../cors.constants';
import { DURATION_PATTERN, durationSeconds } from '../duration';
import {
  connection,
  KEY_32_BYTES,
  keysToken,
  TENANT_ID_PATTERN,
  whereHeld,
} from './rules';

/** Signing people in: the keys that issue sessions, and the OAuth providers. */
export const signInEnv = {
  // Auth. The keys that issue sessions, required only where people sign in
  // and with no default, so every environment states its own:
  // JWT_PRIVATE_KEY signs access tokens (Ed25519, 32 random bytes,
  // base64url; `make auth-keys` prints a set), AUTH_HMAC_KEY protects refresh
  // tokens and the OAuth state.
  JWT_PRIVATE_KEY: whereHeld(KEY_32_BYTES, 'JWT_PRIVATE_KEY'),
  // At most 7 days, the refresh token lifetime and the longest token the
  // keys service signs. Keep it short: 15m is how long a stolen one lives.
  JWT_EXPIRES_IN: Joi.string()
    .default('15m')
    .custom((value: string, helpers) =>
      DURATION_PATTERN.test(value) && durationSeconds(value) <= 604_800
        ? value
        : helpers.error('any.invalid'),
    )
    .messages({
      'any.invalid':
        'JWT_EXPIRES_IN must be a duration such as 15m, at most 7d',
    }),
  // How long a session may be renewed after sign-in before the person signs in
  // again; a week without a refresh ends it before that.
  SESSION_MAX_AGE: Joi.string()
    .default('30d')
    .pattern(DURATION_PATTERN, 'duration such as 30d'),
  AUTH_HMAC_KEY: whereHeld(Joi.string().min(32), 'AUTH_HMAC_KEY'),
  // The key before the last rotation; set it for REFRESH_TOKEN_TTL_SECONDS.
  AUTH_HMAC_KEY_PREVIOUS: Joi.string().min(32).allow('').optional(),
  // Sent to the keys service. Whoever holds it can open a session as anyone,
  // so only the role people sign in through has it.
  KEYS_SERVICE_TOKEN: keysToken('KEYS_SERVICE_TOKEN'),

  OAUTH_TENANT_ID: Joi.string().pattern(TENANT_ID_PATTERN).allow('').optional(),
  // Custom-scheme URLs an OAuth sign-in may return a native shell to
  // (comma-separated, exact match; empty disables native OAuth).
  NATIVE_OAUTH_REDIRECTS: Joi.string()
    .allow('')
    .default(DEFAULT_NATIVE_OAUTH_REDIRECT)
    .custom((value: string, helpers) =>
      nativeOAuthRedirectList(value).every(isNativeCallbackUrl)
        ? value
        : helpers.error('any.invalid'),
    )
    .messages({
      'any.invalid':
        'NATIVE_OAUTH_REDIRECTS must be comma-separated custom-scheme URLs without a fragment (e.g. tropis://auth/callback)',
    }),

  // OAuth providers — a provider without both client values answers its
  // routes with OAUTH_NOT_CONFIGURED (501).
  GOOGLE_CLIENT_ID: Joi.string().allow('').default(''),
  GOOGLE_CLIENT_SECRET: Joi.string().allow('').default(''),
  GOOGLE_CALLBACK_URL: connection(
    Joi.string().uri().allow(''),
    'http://localhost:3100/api/auth/google/callback',
    'the absolute URL of /api/auth/google/callback',
    { key: 'GOOGLE_CLIENT_ID', is: Joi.string().min(1) },
    '',
  ),
  GITHUB_CLIENT_ID: Joi.string().allow('').default(''),
  GITHUB_CLIENT_SECRET: Joi.string().allow('').default(''),
  GITHUB_CALLBACK_URL: connection(
    Joi.string().uri().allow(''),
    'http://localhost:3100/api/auth/github/callback',
    'the absolute URL of /api/auth/github/callback',
    { key: 'GITHUB_CLIENT_ID', is: Joi.string().min(1) },
    '',
  ),
} satisfies Joi.SchemaMap;
