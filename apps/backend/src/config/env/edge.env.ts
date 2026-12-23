import * as Joi from 'joi';
import { DEFAULT_CORS_ORIGIN } from '../cors.constants';
import { connection } from './rules';

/** The public edge: what browsers and partners reach. */
export const edgeEnv = {
  // HTTP
  PORT: Joi.number().default(3100),
  // Public RPC listener (Connect, gRPC and gRPC-Web on one port).
  RPC_PUBLIC_PORT: Joi.number().default(50051),
  // A comma-separated list of WEB origins. The packaged clients' origins are
  // constants appended in cors.constants.ts, not configuration.
  CORS_ORIGIN: connection(
    Joi.string()
      .custom((value: string, helpers) => {
        const parts = value
          .split(',')
          .map((v) => v.trim())
          .filter(Boolean);
        if (!parts.length) return helpers.error('any.invalid');
        for (const part of parts) {
          const { error } = Joi.string().uri().validate(part);
          if (error) return helpers.error('any.invalid');
        }
        return value;
      })
      .messages({
        'any.invalid':
          'CORS_ORIGIN must be a comma-separated list of absolute URLs',
      }),
    DEFAULT_CORS_ORIGIN,
    'a comma-separated list of absolute URLs (the console origins)',
  ),
  // Secure flag of the refresh cookie; default: on unless NODE_ENV is
  // development or test.
  COOKIE_SECURE: Joi.boolean().optional(),
} satisfies Joi.SchemaMap;
