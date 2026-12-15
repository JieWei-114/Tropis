import { createLogger } from '../../common/observability/logger';
import { classifyFailure } from '../capability';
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
  switch (classifyFailure(err)) {
    case 'infra':
      return 'defer';
    case 'permanent':
      return 'dead-letter';
    default:
      return 'retry';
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
  | { kind: 'dead-letter'; reason: 'poison' | 'exhausted'; error: unknown }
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
}

/**
 * Runs one received message through the delivery contract (messaging.port.ts)
 * until it is handled, must be dead-lettered, or the subscription closes.
 * Retries happen in place, so the caller's receive loop handles nothing
 * else meanwhile and a key's later messages cannot overtake this one.
 * The caller acks on `handled`, dead-letters then acks on `dead-letter`, and
 * leaves the message unacked on `closed` (the broker redelivers it).
 */
export async function deliver(delivery: Delivery): Promise<DeliveryOutcome> {
  const { redelivery } = delivery;
  let failures = 0;
  let deferrals = 0;
  for (;;) {
    if (delivery.closed.aborted) return { kind: 'closed' };
    try {
      await attemptOnce(delivery);
      return { kind: 'handled' };
    } catch (err) {
      const decision = deliveryDecision(err);
      if (decision === 'dead-letter') {
        return { kind: 'dead-letter', reason: 'poison', error: err };
      }
      let delayMs: number;
      if (decision === 'defer') {
        delayMs = redeliveryDelay(redelivery, deferrals);
        deferrals += 1;
        consumerMetrics().deferred.inc(delivery.labels);
        logger.warn(
          'handler-deferred',
          'Message handling deferred: a dependency is unavailable; retrying without spending a redelivery',
          {
            ...delivery.fields,
            'messaging.retry.deferrals': deferrals,
            'messaging.retry.delay_ms': delayMs,
          },
          err,
        );
      } else {
        if (failures >= redelivery.maxRedeliveries) {
          return { kind: 'dead-letter', reason: 'exhausted', error: err };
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
