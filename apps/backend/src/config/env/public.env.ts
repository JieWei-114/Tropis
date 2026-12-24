import * as Joi from 'joi';

/** The public role's own: its RPC listener and the session cookie it sets. */
export const publicEnv = {
  // Public RPC listener (Connect, gRPC and gRPC-Web on one port).
  RPC_PUBLIC_PORT: Joi.number().default(50051),
  // Secure flag of the refresh cookie; default: on unless NODE_ENV is
  // development or test.
  COOKIE_SECURE: Joi.boolean().optional(),
  // Signed calls per minute of an API key that was given no quota of its own.
  RATE_LIMIT_API_KEY: Joi.number().integer().min(1).default(600),
  // Whether self sign-up asks for a solved challenge (docs/deployment.md):
  // `turnstile` needs TURNSTILE_SECRET_KEY here and the matching site key in
  // helm (VITE_TURNSTILE_SITE_KEY), or nobody can sign up.
  HUMAN_CHECK_ADAPTER: Joi.string()
    .valid('turnstile', 'disabled')
    .default('disabled'),
  TURNSTILE_SECRET_KEY: Joi.when('HUMAN_CHECK_ADAPTER', {
    is: 'turnstile',
    then: Joi.string().required(),
    otherwise: Joi.string().allow('').optional(),
  }),
} satisfies Joi.SchemaMap;
