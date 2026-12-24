import {
  Injectable,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { DiscoveryService, MetadataScanner } from '@nestjs/core';
import { createLogger } from '../../kernel/observability/logger';
import { usageMetrics } from '../../kernel/observability/usage-metrics';
import { ConsumerRuntime } from './consumer-runtime';
import {
  decodeEvent,
  TENANT_MISMATCH,
  type ConsumedEvent,
} from './event-decoder';
import {
  EVENT_HANDLER_METADATA,
  type ConditionalConsumer,
  type EventHandlerOptions,
} from './event-handler.decorator';
import type { MessageHandler } from './messaging.port';

/** Ceiling of the wait before a consumer that is not ready is asked again. */
const NOT_READY_RETRY_MAX_MS = 60_000;

type Handle = (event: ConsumedEvent<unknown, never>) => Promise<void>;

/** Worker role: runs every @EventHandler method of the process's providers. */
@Injectable()
export class EventHandlersService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly scanner = new MetadataScanner();
  private readonly retries = new Set<NodeJS.Timeout>();
  private destroyed = false;

  constructor(
    private readonly runtime: ConsumerRuntime,
    private readonly discovery: DiscoveryService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const instances = this.discovery
      .getProviders()
      .map((wrapper) => wrapper.instance as unknown)
      .filter((i): i is object => typeof i === 'object' && i !== null);
    // Two tokens may name one instance (useExisting).
    await Promise.all([...new Set(instances)].map((i) => this.register(i)));
  }

  onModuleDestroy(): void {
    this.destroyed = true;
    this.retries.forEach(clearTimeout);
    this.retries.clear();
  }

  /** Subscribes the handlers of one provider; nothing when it has none. */
  async register(instance: object): Promise<void> {
    const handlers = this.handlersOf(instance);
    if (handlers.length) await this.startWhenReady(instance, handlers, 0);
  }

  private handlersOf(instance: object) {
    const prototype = Object.getPrototypeOf(instance) as object | null;
    if (!prototype) return [];
    return this.scanner.getAllMethodNames(prototype).flatMap((name) => {
      const method = (prototype as Record<string, unknown>)[name] as Handle;
      const options = Reflect.getMetadata(EVENT_HANDLER_METADATA, method) as
        | EventHandlerOptions[]
        | undefined;
      return (options ?? []).map((o) => ({ options: o, method }));
    });
  }

  private async startWhenReady(
    instance: object,
    handlers: ReturnType<EventHandlersService['handlersOf']>,
    attempt: number,
  ): Promise<void> {
    if (this.destroyed) return;
    try {
      const { shouldConsume } = instance as Partial<ConditionalConsumer>;
      if (shouldConsume && !(await shouldConsume.call(instance))) return;
    } catch (err) {
      if (this.destroyed) return;
      const delayMs = Math.min(NOT_READY_RETRY_MAX_MS, 1000 * 2 ** attempt);
      createLogger(handlers[0].options.module).error(
        'consumer-not-ready',
        'Consumer cannot start yet; it waits and tries again',
        err,
        {
          'messaging.consumer.group.name': handlers
            .map((h) => h.options.subscription)
            .join(','),
          'retry.attempt': attempt + 1,
          'retry.delay_ms': delayMs,
        },
      );
      const timer = setTimeout(() => {
        this.retries.delete(timer);
        void this.startWhenReady(instance, handlers, attempt + 1);
      }, delayMs);
      this.retries.add(timer);
      return;
    }
    // Destroyed while it was being asked.
    if (this.destroyed) return;
    for (const { options, method } of handlers) {
      this.runtime.start(options, messageHandler(options, method, instance));
    }
  }
}

/** What the broker calls for `method`: decodes the event, then hands it over. */
function messageHandler(
  options: EventHandlerOptions,
  method: Handle,
  instance: object,
): MessageHandler {
  const logger = createLogger(options.module);
  return async (_raw, envelope, signal) => {
    const decoded = decodeEvent(envelope, options);
    if (decoded === TENANT_MISMATCH) {
      logger.warn(
        'event-tenant-mismatch',
        'Event data names another tenant than its envelope; dropped',
        { 'event.id': envelope.id },
      );
      return;
    }
    await method.call(instance, {
      ...decoded,
      envelope,
      subscription: options.subscription,
      signal,
    } as ConsumedEvent<unknown, never>);
    if (envelope.tenantid) {
      usageMetrics.tenantEvent(envelope.tenantid, options.subscription);
    }
  };
}
