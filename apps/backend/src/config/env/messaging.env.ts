import * as Joi from 'joi';
import { connection, inProduction } from './rules';

const NO_TOKEN =
  'PULSAR_TOKEN is required in production: a token of this role (docs/deployment.md#pulsar-access); ALLOW_DEV_SECRETS=true accepts a broker without authentication on a throwaway dev cluster only';

/** The event bus: published to by every role with an API that writes, consumed by the worker. */
export const messagingEnv = {
  // Messaging — selects the MessagingPort adapter (src/infrastructure/messaging/).
  // Adding a broker means implementing the port, registering it in
  // messaging.module.ts and adding its name to the valid() list here.
  MESSAGING_ADAPTER: Joi.string()
    .valid('pulsar', 'kafka', 'disabled')
    .default('pulsar'),
  // Redelivery of a failed message: the delay doubles from the base up to
  // the ceiling, then it is dead-lettered. A dependency outage is retried at
  // the same pace without spending redeliveries (messaging.port.ts).
  MESSAGING_MAX_REDELIVERIES: Joi.number().integer().min(0).default(10),
  MESSAGING_REDELIVERY_DELAY_MS: Joi.number().integer().min(100).default(1000),
  MESSAGING_MAX_REDELIVERY_DELAY_MS: Joi.number()
    .integer()
    .min(100)
    .max(50000)
    .default(30000),
  // Messages one subscription settles at once (messaging.port.ts: one at a
  // time per ordering key; Kafka: partitions at once). Throughput of a
  // consumer is about concurrency / handler latency per pod.
  MESSAGING_CONSUMER_CONCURRENCY: Joi.number()
    .integer()
    .min(1)
    .max(256)
    .default(16),

  // Kafka (used when MESSAGING_ADAPTER=kafka) — comma-separated host:port list.
  KAFKA_BROKERS: connection(
    Joi.string(),
    'localhost:9092',
    'a comma-separated host:port list',
    { key: 'MESSAGING_ADAPTER', is: 'kafka' },
  ),
  KAFKA_CLIENT_ID: Joi.string().default('tropis-backend'),

  // Pulsar
  PULSAR_SERVICE_URL: connection(
    Joi.string(),
    'pulsar://localhost:6650',
    'a pulsar:// or pulsar+ssl:// URL',
    { key: 'MESSAGING_ADAPTER', is: 'pulsar' },
  ),
  // What this role signs in to the broker with: a token of its own, which the
  // broker lets do what infra/pulsar/access.txt says. In production a broker
  // that asks for none is refused: whoever reached its port could publish an
  // event in any tenant's name, and the consumers would believe it.
  PULSAR_TOKEN: Joi.when('MESSAGING_ADAPTER', {
    is: 'pulsar',
    then: inProduction(
      Joi.string().allow('').optional(),
      Joi.string().required().messages({
        'any.required': NO_TOKEN,
        'string.empty': NO_TOKEN,
      }),
    ),
    otherwise: Joi.string().allow('').optional(),
  }),
  // `<tenant>/<namespace>` every topic of this deployment lives in. One per
  // environment, so deployments sharing a cluster never read each other's
  // events (a subscription name cannot isolate them: every subscription of
  // a topic receives every message published to it).
  PULSAR_NAMESPACE: connection(
    Joi.string().pattern(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
    'public/default',
    'a <tenant>/<namespace> created for this environment, e.g. tropis/staging',
    { key: 'MESSAGING_ADAPTER', is: 'pulsar' },
  ),
} satisfies Joi.SchemaMap;
