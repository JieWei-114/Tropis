import { counter, gauge, histogram } from '../../kernel/observability/metrics';

export const MESSAGING_PROCESSED_METRIC = 'tropis_messaging_processed_total';
export const MESSAGING_FAILED_METRIC = 'tropis_messaging_failed_total';
export const MESSAGING_DEAD_LETTERED_METRIC =
  'tropis_messaging_dead_lettered_total';
export const MESSAGING_DEFERRED_METRIC = 'tropis_messaging_deferred_total';
export const MESSAGING_LAG_METRIC = 'tropis_messaging_consume_lag_seconds';
export const MESSAGING_IN_FLIGHT_METRIC = 'tropis_messaging_in_flight';

/** Lag reaches minutes during a backlog, so the buckets go well past the RPC ones. */
const LAG_BUCKETS = [
  0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 300, 900,
];

type ConsumerLabel = 'system' | 'destination' | 'subscription';

const LABELS: readonly ConsumerLabel[] = [
  'system',
  'destination',
  'subscription',
];

/**
 * Consumer throughput, per adapter, topic and subscription (both bounded:
 * topics and subscriptions are code constants). `failed` counts attempts,
 * so one message redelivered three times counts three; `deferred` is the
 * share of those that waited out a dependency outage.
 */
export function consumerMetrics() {
  return {
    processed: counter(
      MESSAGING_PROCESSED_METRIC,
      'Messages a consumer handled successfully',
      LABELS,
    ),
    failed: counter(
      MESSAGING_FAILED_METRIC,
      'Message handling attempts that failed and were nacked',
      LABELS,
    ),
    deadLettered: counter(
      MESSAGING_DEAD_LETTERED_METRIC,
      'Messages routed to the dead-letter topic: poison at once, others after their last redelivery',
      LABELS,
    ),
    deferred: counter(
      MESSAGING_DEFERRED_METRIC,
      'Failed attempts retried without spending a redelivery because a dependency was unavailable',
      LABELS,
    ),
    /**
     * Publish time to the start of handling, per message. Its rise is the consumer falling
     * behind the producers (backlog), seen from inside the process; the
     * broker's own backlog metrics count the messages not yet received.
     */
    lag: histogram(
      MESSAGING_LAG_METRIC,
      'Seconds from publish to the start of handling, per consumed message',
      LABELS,
      undefined,
      LAG_BUCKETS,
    ),
    /** Messages received and not yet settled; at the window (CONSUMER_WINDOW_FACTOR) the loop stops receiving. */
    inFlight: gauge(
      MESSAGING_IN_FLIGHT_METRIC,
      'Messages a subscription has received and not yet settled',
      LABELS,
    ),
  };
}

export function consumerLabels(
  system: string,
  destination: string,
  subscription: string,
): Record<ConsumerLabel, string> {
  return { system, destination, subscription };
}
