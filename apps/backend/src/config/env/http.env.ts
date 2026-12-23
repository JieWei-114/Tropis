import * as Joi from 'joi';
import { DEFAULT_CORS_ORIGIN } from '../cors.constants';
import { connection } from './rules';

/** The HTTP listener of the roles browsers and partners reach. */
export const httpEnv = {
  // HTTP
  PORT: Joi.number().default(3100),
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
} satisfies Joi.SchemaMap;
