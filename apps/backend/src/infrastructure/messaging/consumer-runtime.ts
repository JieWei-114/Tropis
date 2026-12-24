import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { createLogger } from '../../kernel/observability/logger';
import {
  CapabilityDisabledError,
  capabilityDown,
  capabilityUp,
  type CapabilityHealth,
  type HealthCheckable,
} from '../capability';
import {
  MESSAGING,
  type MessageHandler,
  type MessageSubscription,
  type MessagingPort,
  type SubscribeOptions,
} from './messaging.port';

/** What a consumer listens to, and how. */
export interface ConsumerTarget extends SubscribeOptions {
  topic: string;
  subscription: string;
  /** Log module of the consumer. */
  module: string;
}

/** First resubscribe delay; doubles per failed attempt up to the cap. */
export const RESUBSCRIBE_BASE_MS = 1_000;
export const RESUBSCRIBE_MAX_MS = 30_000;

export type ConsumerState = 'starting' | 'running' | 'retrying' | 'disabled';

export interface ConsumerStatus {
  topic: string;
  subscription: string;
  state: ConsumerState;
  /** Failed subscribe attempts since the last success. */
  failures: number;
}

/** A consumer started by ConsumerRuntime.start(). */
export interface ConsumerHandle {
  /** Stops consuming and stops resubscribing. */
  close(): Promise<void>;
}

/**
 * Keeps the subscriptions of this process alive: a failed subscribe is
 * retried with exponential backoff (RESUBSCRIBE_BASE_MS up to
 * RESUBSCRIBE_MAX_MS), and a subscription that stops on its own is subscribed
 * again the same way. health() is down while any started consumer is not
 * running, which the worker role's readiness requires (the `consumers`
 * probe). What a message means is not its concern: the handler gets it as the
 * broker delivered it.
 */
@Injectable()
export class ConsumerRuntime implements HealthCheckable, OnModuleDestroy {
  private readonly consumers = new Set<RunningConsumer>();

  constructor(@Inject(MESSAGING) private readonly messaging: MessagingPort) {}

  start(target: ConsumerTarget, handler: MessageHandler): ConsumerHandle {
    const { topic, subscription, module, type, start, concurrency } = target;
    const running = new RunningConsumer(
      () =>
        this.messaging.subscribe(topic, subscription, handler, {
          type: type ?? 'shared',
          ...(start && { start }),
          ...(concurrency && { concurrency }),
        }),
      { topic, subscription },
      createLogger(module),
    );
    this.consumers.add(running);
    running.begin();
    return {
      close: async () => {
        this.consumers.delete(running);
        await running.close();
      },
    };
  }

  /** Every started consumer and whether it is receiving. */
  status(): ConsumerStatus[] {
    return [...this.consumers].map((c) => c.status());
  }

  /** Down while any started consumer is not subscribed; up with none. */
  health(): Promise<CapabilityHealth> {
    const waiting = this.status().filter(
      (c) => c.state !== 'running' && c.state !== 'disabled',
    );
    if (!waiting.length) return Promise.resolve(capabilityUp('consumers'));
    return Promise.resolve(
      capabilityDown(
        'consumers',
        `not subscribed: ${waiting.map((c) => `${c.subscription} (${c.state})`).join(', ')}`,
      ),
    );
  }

  async onModuleDestroy(): Promise<void> {
    const all = [...this.consumers];
    this.consumers.clear();
    await Promise.all(all.map((c) => c.close()));
  }
}

/** One started consumer: subscribes, and resubscribes when it stops. */
class RunningConsumer {
  private state: ConsumerState = 'starting';
  private failures = 0;
  private subscription: MessageSubscription | null = null;
  private timer: NodeJS.Timeout | null = null;
  private closed = false;
  private attempt: Promise<void> | null = null;

  constructor(
    private readonly subscribe: () => Promise<MessageSubscription>,
    private readonly target: { topic: string; subscription: string },
    private readonly logger: ReturnType<typeof createLogger>,
  ) {}

  status(): ConsumerStatus {
    return { ...this.target, state: this.state, failures: this.failures };
  }

  begin(): void {
    if (this.closed) return;
    this.attempt = this.connect();
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.attempt;
    const sub = this.subscription;
    this.subscription = null;
    await sub?.close();
  }

  private fields() {
    return {
      'messaging.destination.name': this.target.topic,
      'messaging.consumer.group.name': this.target.subscription,
    };
  }

  private async connect(): Promise<void> {
    let sub: MessageSubscription;
    try {
      sub = await this.subscribe();
    } catch (err) {
      if (err instanceof CapabilityDisabledError) {
        this.state = 'disabled';
        this.logger.info(
          'consumer-disabled',
          'Messaging is disabled; consumer not started',
          this.fields(),
        );
        return;
      }
      this.failures += 1;
      this.state = 'retrying';
      const delay = this.delay();
      this.logger.warn(
        'consumer-subscribe-failed',
        'Subscribe failed; retrying',
        {
          ...this.fields(),
          'messaging.retry.attempt': this.failures,
          'messaging.retry.delay_ms': delay,
        },
        err,
      );
      this.retryAfter(delay);
      return;
    }
    if (this.closed) {
      await sub.close();
      return;
    }
    this.subscription = sub;
    this.failures = 0;
    this.state = 'running';
    this.logger.info('consumer-started', 'Consumer subscribed', this.fields());
    void sub.stopped?.then((reason) => {
      if (this.closed || this.subscription !== sub) return;
      this.subscription = null;
      this.state = 'retrying';
      this.failures += 1;
      this.logger.warn(
        'consumer-stopped',
        'Subscription stopped; resubscribing',
        this.fields(),
        reason,
      );
      this.retryAfter(this.delay());
    });
  }

  private delay(): number {
    return Math.min(
      RESUBSCRIBE_MAX_MS,
      RESUBSCRIBE_BASE_MS * 2 ** Math.max(0, this.failures - 1),
    );
  }

  private retryAfter(delayMs: number): void {
    if (this.closed) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.begin();
    }, delayMs);
    this.timer.unref?.();
  }
}
