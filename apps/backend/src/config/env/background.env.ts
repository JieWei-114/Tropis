import * as Joi from 'joi';
import { connection } from './rules';

/** Work only the worker does: mail, stream processing, retention. */
export const backgroundEnv = {
  LOCK_ADAPTER: Joi.string().valid('redis', 'disabled').default('redis'),
  // The one engine that writes analytics events to OLAP: `node` (the
  // AnalyticsProcessor) or `flink` (services/flink).
  STREAM_ENGINE: Joi.string().valid('node', 'flink').default('node'),

  // Days a deleted account keeps its personal data before the daily job
  // anonymizes it (UserRetentionJob). Unset: never, which is the default on
  // purpose: anonymizing is irreversible, so each environment turns it on
  // with a decided period (docs/deployment.md#data-retention).
  DELETED_USER_RETENTION_DAYS: Joi.number().integer().min(1).optional(),
  // `log` writes each message to the log instead of sending it (development).
  MAIL_ADAPTER: Joi.string().valid('smtp', 'log').default('smtp'),

  // SMTP (Mailpit locally)
  SMTP_HOST: connection(Joi.string(), 'localhost', 'the SMTP relay host', {
    key: 'MAIL_ADAPTER',
    is: 'smtp',
  }),
  SMTP_PORT: Joi.number().default(1025),
  SMTP_USER: Joi.string().optional().allow(''),
  SMTP_PASS: Joi.string().optional().allow(''),
  SMTP_FROM: connection(
    Joi.string(),
    'noreply@tropis.local',
    'the sender address, e.g. noreply@yourdomain.com',
    { key: 'MAIL_ADAPTER', is: 'smtp' },
  ),
} satisfies Joi.SchemaMap;
