import { createLogger } from '../../kernel/observability/logger';
import { classifyFailure, WorkInProgressError } from '../capability';
import { consumerMetrics } from './messaging.metrics';
import {
  MESSAGING_HANDLER_TIMEOUT_MS,
  PoisonMessageError,
  redeliveryDelay,
  RetryLaterError,
  type RedeliveryOptions,
} from './messaging.port';

const logger = createLogger('messaging');

/**
 * What to do with a message whose handler threw:
 * - `dead-letter`: a poison message; no retry can fix it;
 * - `defer`: a dependency is down (or the work is held elsewhere); retry
 *   without spending a redelivery;
 * - `retry`: retry within the redelivery budget, then dead-letter.
 */
export type DeliveryDecision = 'dead-letter' | 'defer' | 'retry';

export function deliveryDecision(err: unknown): DeliveryDecision {
  if (err instanceof PoisonMessageError) return 'dead-letter';
  if (err instanceof RetryLaterError) return 'defer';
  if (err instanceof WorkInProgressError) return 'defer';
  switch (classifyFailure(err)) {
    case 'infra':
      return 'defer';
    case 'permanent':
      return 'dead-letter';
    default:
      return 'retry';
  }
}

/**
 * How long a message may defer while its subscription keeps handling others
 * before its failure counts against its own redelivery budget.
 */
export const DEFER_ISOLATION_MS = 120_000;

/**
 * When a subscription last handled a message. A `defer` says "a dependency
 * is down, wait without spending redeliveries", which is right while nothing
 * gets through. Once other messages of the same subscription succeed and
 * this one still defers, the dependency is up for them: the failure belongs
 * to this message (say, one record a downstream keeps refusing with a 503),
 * and waiting on it forever would hold its key, and the slots of the
 * messages queued behind it, for good. A WorkInProgressError never counts:
 * nothing failed, and the work it waits for goes on.
 */
export class SubscriptionProgress {
  private lastHandledAt = 0;

  handled(): void {
    this.lastHandledAt = Date.now();
  }

  handledSince(time: number): boolean {
    return this.lastHandledAt > time;
  }
}

/** An attempt that outran MESSAGING_HANDLER_TIMEOUT_MS. */
export class HandlerTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`Handler did not settle within ${timeoutMs}ms; attempt abandoned`);
    this.name = 'HandlerTimeoutError';
  }
}

export type DeliveryOutcome =
  | { kind: 'handled' }
  | {
      kind: 'dead-letter';
      reason: 'poison' | 'exhausted';
      error: unknown;
      /** Times the handler was called, the last one included. */
      attempts: number;
    }
  | { kind: 'closed' };

export interface Delivery {
  /** One handler attempt; `signal` aborts when the attempt is abandoned. */
  attempt(signal: AbortSignal): Promise<void>;
  redelivery: RedeliveryOptions;
  /** Aborts when the subscription closes: retry waits end at once. */
  closed: AbortSignal;
  /** Kept alive while a retry waits (Kafka's group heartbeat). */
  heartbeat?: () => Promise<void>;
  heartbeatEveryMs?: number;
  /** Metric labels and log fields of the subscription. */
  labels: Record<'system' | 'destination' | 'subscription', string>;
  fields: Record<string, unknown>;
  handlerTimeoutMs?: number;
  /** The subscription's progress; enables DEFER_ISOLATION_MS. */
  progress?: SubscriptionProgress;
  /** Overrides DEFER_ISOLATION_MS (tests). */
  deferIsolationMs?: number;
}

/**
 * Runs one received message through the delivery contract (messaging.port.ts)
 * until it is handled, must be dead-lettered, or the subscription closes.
 * Retries happen in place, and the caller runs one message of a key at a
 * time (KeyedLimiter), so a key's later messages cannot overtake this one
 * while those of other keys go on.
 * The caller acks on `handled`, dead-letters then acks on `dead-letter`, and
 * leaves the message unacked on `closed` (the broker redelivers it).
 */
export async function deliver(delivery: Delivery): Promise<DeliveryOutcome> {
  const { redelivery } = delivery;
  let failures = 0;
  let deferrals = 0;
  let attempts = 0;
  let deferringSince: number | undefined;
  const isolateAfter = delivery.deferIsolationMs ?? DEFER_ISOLATION_MS;
  for (;;) {
    if (delivery.closed.aborted) return { kind: 'closed' };
    attempts += 1;
    try {
      await attemptOnce(delivery);
      delivery.progress?.handled();
      return { kind: 'handled' };
    } catch (err) {
      let decision = deliveryDecision(err);
      if (decision === 'defer') {
        deferringSince ??= Date.now();
        if (
          !(err instanceof WorkInProgressError) &&
          Date.now() - deferringSince >= isolateAfter &&
          delivery.progress?.handledSince(deferringSince)
        ) {
          decision = 'retry';
          logger.warn(
            'handler-defer-isolated',
            'Message keeps deferring while others are handled; counting its failures from now on',
            {
              ...delivery.fields,
              'messaging.retry.deferrals': deferrals,
            },
            err,
          );
        }
      }
      if (decision === 'dead-letter') {
        return { kind: 'dead-letter', reason: 'poison', error: err, attempts };
      }
      let delayMs: number;
      if (decision === 'defer') {
        delayMs = redeliveryDelay(redelivery, deferrals);
        deferrals += 1;
        consumerMetrics().deferred.inc(delivery.labels);
        logger.warn(
          'handler-deferred',
          'Message handling deferred: a dependency is unavailable or not done yet; retrying without spending a redelivery',
          {
            ...delivery.fields,
            'messaging.retry.deferrals': deferrals,
            'messaging.retry.delay_ms': delayMs,
          },
          err,
        );
      } else {
        if (failures >= redelivery.maxRedeliveries) {
          return {
            kind: 'dead-letter',
            reason: 'exhausted',
            error: err,
            attempts,
          };
        }
        delayMs = redeliveryDelay(redelivery, failures);
        failures += 1;
        logger.warn(
          'handler-failed',
          'Message handler failed; retrying before dead-lettering',
          {
            ...delivery.fields,
            'messaging.retry.attempt': failures,
            'messaging.retry.max': redelivery.maxRedeliveries,
            'messaging.retry.delay_ms': delayMs,
          },
          err,
        );
      }
      if (!(await waitUnlessClosed(delivery, delayMs))) {
        return { kind: 'closed' };
      }
    }
  }
}

/**
 * One attempt, abandoned after the handler timeout: its signal is aborted
 * and the attempt fails with HandlerTimeoutError. A closing subscription
 * does not abort it; shutdown lets the attempt in flight finish.
 */
async function attemptOnce(delivery: Delivery): Promise<void> {
  const timeoutMs = delivery.handlerTimeoutMs ?? MESSAGING_HANDLER_TIMEOUT_MS;
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new HandlerTimeoutError(timeoutMs);
      controller.abort(err);
      reject(err);
    }, timeoutMs);
  });
  const work = Promise.resolve().then(() =>
    delivery.attempt(controller.signal),
  );
  // An abandoned attempt may still settle later; that must not surface as
  // an unhandled rejection.
  work.catch(() => undefined);
  try {
    await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Sleeps `ms` (heartbeating meanwhile); false when the subscription closed. */
async function waitUnlessClosed(
  delivery: Delivery,
  ms: number,
): Promise<boolean> {
  const until = Date.now() + ms;
  const slice = delivery.heartbeat
    ? (delivery.heartbeatEveryMs ?? 3_000)
    : Number.POSITIVE_INFINITY;
  while (!delivery.closed.aborted && Date.now() < until) {
    await sleepUnlessAborted(
      Math.min(slice, until - Date.now()),
      delivery.closed,
    );
    if (!delivery.closed.aborted && delivery.heartbeat) {
      await delivery.heartbeat();
    }
  }
  return !delivery.closed.aborted;
}

function sleepUnlessAborted(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}
