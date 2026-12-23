import * as Joi from 'joi';

/** The public role's own: its RPC listener and the session cookie it sets. */
export const publicEnv = {
  // Public RPC listener (Connect, gRPC and gRPC-Web on one port).
  RPC_PUBLIC_PORT: Joi.number().default(50051),
  // Secure flag of the refresh cookie; default: on unless NODE_ENV is
  // development or test.
  COOKIE_SECURE: Joi.boolean().optional(),
} satisfies Joi.SchemaMap;
