import { DynamicModule, Module } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type Pulsar from 'pulsar-client';
import { adapter, defineCapability } from '../capability';
import {
  PULSAR_CLIENT,
  PulsarConnectionModule,
} from '../connections/pulsar/pulsar-connection.module';
import { DedupModule } from '../dedup/dedup.module';
import { DisabledMessagingAdapter } from './adapters/disabled/disabled-messaging.adapter';
import { KafkaMessagingAdapter } from './adapters/kafka/kafka-messaging.adapter';
import { PulsarMessagingAdapter } from './adapters/pulsar/pulsar-messaging.adapter';
import { ConsumerRuntime } from './consumer-runtime';
import { ConsumersHealthIndicator } from './consumers.health';
import { DEFAULT_CONSUMER_CONCURRENCY } from './messaging.concurrency';
import { Idempotency } from './idempotency';
import { MessagingHealthIndicator } from './messaging.health';
import {
  DEFAULT_REDELIVERY,
  MESSAGING,
  type MessagingAdapterName,
  type MessagingAdapter,
  type RedeliveryOptions,
} from './messaging.port';

function redeliveryFrom(config: ConfigService): RedeliveryOptions {
  return {
    maxRedeliveries: Number(
      config.get<number>(
        'MESSAGING_MAX_REDELIVERIES',
        DEFAULT_REDELIVERY.maxRedeliveries,
      ),
    ),
    redeliveryDelayMs: Number(
      config.get<number>(
        'MESSAGING_REDELIVERY_DELAY_MS',
        DEFAULT_REDELIVERY.redeliveryDelayMs,
      ),
    ),
    maxRedeliveryDelayMs: Number(
      config.get<number>(
        'MESSAGING_MAX_REDELIVERY_DELAY_MS',
        DEFAULT_REDELIVERY.maxRedeliveryDelayMs!,
      ),
    ),
  };
}

function concurrencyFrom(config: ConfigService): number {
  return Number(
    config.get<number>(
      'MESSAGING_CONSUMER_CONCURRENCY',
      DEFAULT_CONSUMER_CONCURRENCY,
    ),
  );
}

/**
 * Provides MESSAGING (MessagingPort) and what consumers are built from
 * (ConsumerRuntime, Idempotency), adapter chosen by MESSAGING_ADAPTER:
 * `pulsar` (default) reuses PULSAR_CLIENT, which is opened only when Pulsar is
 * selected, with its topics in PULSAR_NAMESPACE; `kafka` owns its own kafkajs client
 * (KAFKA_BROKERS, KAFKA_CLIENT_ID); `disabled` rejects publish/subscribe.
 * Redelivery comes from MESSAGING_MAX_REDELIVERIES,
 * MESSAGING_REDELIVERY_DELAY_MS and MESSAGING_MAX_REDELIVERY_DELAY_MS,
 * consumer concurrency from MESSAGING_CONSUMER_CONCURRENCY.
 */
@Module({})
export class MessagingModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (MessagingModule.root ??= defineCapability<
      MessagingAdapter,
      MessagingAdapterName
    >({
      module: MessagingModule,
      capability: 'messaging',
      token: MESSAGING,
      selector: 'MESSAGING_ADAPTER',
      fallback: 'pulsar',
      adapters: {
        pulsar: adapter({
          connection: PulsarConnectionModule,
          inject: [PULSAR_CLIENT],
          create: (config, pulsar: Pulsar.Client) =>
            new PulsarMessagingAdapter(pulsar, {
              namespace: config.getOrThrow<string>('PULSAR_NAMESPACE'),
              redelivery: redeliveryFrom(config),
              concurrency: concurrencyFrom(config),
            }),
        }),
        kafka: adapter({
          create: (config) =>
            new KafkaMessagingAdapter({
              brokers: config
                .getOrThrow<string>('KAFKA_BROKERS')
                .split(',')
                .map((b) => b.trim())
                .filter(Boolean),
              clientId: config.getOrThrow<string>('KAFKA_CLIENT_ID'),
              redelivery: redeliveryFrom(config),
              concurrency: concurrencyFrom(config),
            }),
        }),
        disabled: adapter({ create: () => new DisabledMessagingAdapter() }),
      },
      imports: [DedupModule.forRoot()],
      exports: [
        ConsumerRuntime,
        Idempotency,
        MessagingHealthIndicator,
        ConsumersHealthIndicator,
      ],
    }));
  }
}
