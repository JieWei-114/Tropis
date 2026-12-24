import { parseTenantId } from '../../kernel/tenant/tenant.context';
import {
  Injectable,
  Inject,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { InjectMetric } from '@willsoto/nestjs-prometheus';
import { Gauge } from 'prom-client';
import { counter } from '../../kernel/observability/metrics';
import { createLogger } from '../../kernel/observability/logger';
import {
  CapabilityDisabledError,
  CapabilityUnavailableError,
  classifyFailure,
} from '../capability';
import { runInExtractedContext } from '../../kernel/observability/propagation';
import { OutboxService } from './outbox.service';
import { MESSAGING } from '../messaging/messaging.port';
import type {
  EventAttributes,
  MessagingPort,
} from '../messaging/messaging.port';
import { OutboxLeases, type AggregateLease } from './outbox.leases';
import {
  AGGREGATE_LEASE_TTL_MS,
  AGGREGATES_PER_POLL,
  BACKLOG_GAUGE_INTERVAL_MS,
  BROKER_DOWN_MAX_DELAY_MS,
  CANDIDATES_PER_POLL,
  HEAD_WATCH_RETRY_MS,
  LEASE_RENEW_INTERVAL_MS,
  MAX_ATTEMPTS,
  OUTBOX_POLL_INTERVAL_MS,
  OUTBOX_BACKLOG_METRIC,
  OUTBOX_PUBLISH_FAILED_METRIC,
  OUTBOX_PUBLISHED_METRIC,
  OUTBOX_RELAY_LAST_POLL_METRIC,
  OUTBOX_PUBLISH_TIMEOUT_MS,
  OUTBOX_REPOLL_DELAY_MS,
  OUTBOX_EVENT_SOURCE,
  RELAY_CONCURRENCY,
  ROWS_PER_AGGREGATE,
} from './outbox.constants';
import { OutboxStatus, type OutboxDocument } from './outbox.schema';

/** The CloudEvents attributes of a row. */
export function eventAttributesOf(row: OutboxDocument): {
  event: EventAttributes;
  tenantId?: string;
  traceparent?: string;
  tracestate?: string;
} {
  return {
    event: {
      id: row.event.id,
      type: row.event.type,
      subject: row.event.subject ?? row.aggregateId,
      schemaVersion: row.event.schemaVersion,
      time: new Date(row.event.time).toISOString(),
      source: OUTBOX_EVENT_SOURCE,
    },
    tenantId: row.event.tenantId,
    traceparent: row.event.traceparent,
    tracestate: row.event.tracestate,
  };
}

/** Fisher-Yates, in place. */
function shuffle<T>(items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

/**
 * How a poll ended: `full` means work was left over, so poll again now;
 * `brokerDown` that the broker was unreachable, so back off.
 */
type PollOutcome = { full: boolean; brokerDown?: boolean };

type AggregateOutcome =
  | 'held'
  | 'relayed'
  | 'drained'
  | 'lease-down'
  | 'broker-down'
  | 'messaging-disabled';

type PublishOutcome =
  | 'published'
  | 'failed'
  | 'broker-down'
  | 'messaging-disabled';

/** Outcomes after which nothing else in this poll can succeed. */
const STOPS_POLL: ReadonlySet<AggregateOutcome> = new Set([
  'lease-down',
  'broker-down',
  'messaging-disabled',
]);

function relayMetrics() {
  return {
    published: counter(
      OUTBOX_PUBLISHED_METRIC,
      'Outbox events published to the broker',
      [] as const,
    ),
    failed: counter(
      OUTBOX_PUBLISH_FAILED_METRIC,
      'Failed outbox publish attempts, by the status the row moved to',
      ['result'] as const,
    ),
  };
}

/** A publish still unanswered after `ms` counts as a broker outage. */
function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new CapabilityUnavailableError('messaging', {
            cause: new Error(`Publish timed out after ${ms}ms`),
          }),
        ),
      ms,
    );
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

function isDue(row: OutboxDocument, now: number): boolean {
  if (row.status === OutboxStatus.PENDING) return true;
  if (row.status !== OutboxStatus.FAILED) return false;
  return !row.nextAttemptAt || row.nextAttemptAt.getTime() <= now;
}

/**
 * Publishes outbox rows to the message broker as CloudEvents (binary mode:
 * the row's event attributes become the `ce_*` properties, its payload the
 * body, its stored traceparent the parent of the publish span).
 *
 * Any number of instances run this at once. Each poll reads a window of due
 * aggregates (in random order when it is wider than a batch, so instances
 * spread out), skips those whose lease another instance holds, and works on
 * up to RELAY_CONCURRENCY aggregates at once, each while holding its lease
 * and one row at a time, re-reading the head row under the lease, so an
 * aggregate's events leave in order and no row is published by two
 * instances at once.
 *
 * A failed publish is classified (capability/failure-class.ts): a broker
 * outage or a publish timeout leaves the row untouched (no attempt spent),
 * stops the poll and backs the relay off up to BROKER_DOWN_MAX_DELAY_MS;
 * a rejection of the message itself moves the row to DEAD at once; any
 * other failure spends one of MAX_ATTEMPTS. The lease outlives the publish
 * timeout and is renewed while a publish is in flight. A poll that relayed a
 * full batch is followed by another at once; otherwise the relay waits for a
 * new event (watchHeads) or OUTBOX_POLL_INTERVAL_MS, whichever is first.
 * Every message is keyed by its aggregate id, so
 * the broker keeps an aggregate's events in order to keyed consumers.
 */
@Injectable()
export class OutboxRelay implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = createLogger('outbox');
  private inFlight: Promise<void> | null = null;
  private stopping = false;
  private timer: NodeJS.Timeout | null = null;
  private headsRepaired = false;
  private disabledLogged = false;
  /** Consecutive polls that found the broker unreachable. */
  private brokerDownPolls = 0;
  /** The broker took, or itself refused, a message in this poll. */
  private brokerAnswered = false;
  /** An event arrived during a poll, which may have looked too early. */
  private woken = false;
  private watch: { close(): Promise<void> } | null = null;
  private watchRetry: NodeJS.Timeout | null = null;

  constructor(
    private readonly outboxService: OutboxService,
    @Inject(MESSAGING) private readonly broker: MessagingPort,
    private readonly leases: OutboxLeases,
    @InjectMetric(OUTBOX_BACKLOG_METRIC)
    private readonly rowsGauge: Gauge<'status'>,
    @InjectMetric(OUTBOX_RELAY_LAST_POLL_METRIC)
    private readonly lastPollGauge: Gauge<string>,
  ) {}

  /**
   * Polls OUTBOX_POLL_INTERVAL_MS after the end of a partial poll and
   * OUTBOX_REPOLL_DELAY_MS after a full one, and refreshes this instance's
   * backlog gauge every BACKLOG_GAUGE_INTERVAL_MS so every relay's series
   * stays current.
   */
  async onApplicationBootstrap(): Promise<void> {
    await this.outboxService.assertIndexes();
    let gaugeAt = 0;
    this.tick = (delayMs: number): void => {
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.timer = null;
        this.woken = false;
        let outcome: PollOutcome = { full: false };
        void (async () => {
          outcome = await this.relay();
          if (
            !this.stopping &&
            Date.now() - gaugeAt >= BACKLOG_GAUGE_INTERVAL_MS
          ) {
            gaugeAt = Date.now();
            await this.publishBacklogGauge();
          }
        })().finally(() => {
          if (!this.stopping) this.tick(this.nextDelay(outcome));
        });
      }, delayMs);
    };
    this.tick(OUTBOX_POLL_INTERVAL_MS);
    this.watchHeads();
  }

  private tick: (delayMs: number) => void = () => undefined;

  /** Polls now, unless a poll is running (it repeats) or the broker is down. */
  private wake(): void {
    if (this.stopping || this.brokerDownPolls > 0) return;
    this.woken = true;
    // No timer: a poll is running, and nextDelay reads `woken` after it.
    if (this.timer) this.tick(OUTBOX_REPOLL_DELAY_MS);
  }

  private watchHeads(): void {
    const reopen = (err: unknown) => {
      if (this.stopping) return;
      this.logger.warn(
        'head-watch-failed',
        'Outbox change stream closed; events wait for the next poll until it is back',
        { 'retry.delay_ms': HEAD_WATCH_RETRY_MS },
        err,
      );
      void this.watch?.close();
      this.watch = null;
      if (this.watchRetry) clearTimeout(this.watchRetry);
      this.watchRetry = setTimeout(
        () => this.watchHeads(),
        HEAD_WATCH_RETRY_MS,
      );
    };
    this.watch = this.outboxService.watchHeads(() => this.wake(), reopen);
  }

  /** The pause before the next poll, backing off while the broker is down. */
  private nextDelay(outcome: PollOutcome): number {
    if (outcome.brokerDown) {
      return Math.min(
        OUTBOX_POLL_INTERVAL_MS * Math.pow(2, this.brokerDownPolls - 1),
        BROKER_DOWN_MAX_DELAY_MS,
      );
    }
    return outcome.full || this.woken
      ? OUTBOX_REPOLL_DELAY_MS
      : OUTBOX_POLL_INTERVAL_MS;
  }

  async relay(): Promise<PollOutcome> {
    if (this.inFlight || this.stopping) return { full: false };
    const poll = this.poll();
    this.inFlight = poll.then(() => undefined);
    try {
      return await poll;
    } finally {
      this.inFlight = null;
    }
  }

  /** Stops new polls and waits for the one in flight, before connections close. */
  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.watchRetry) clearTimeout(this.watchRetry);
    await this.watch?.close();
    await this.inFlight;
  }

  private async poll(): Promise<PollOutcome> {
    let full = false;
    this.brokerAnswered = false;
    try {
      if (!this.headsRepaired) {
        await this.outboxService.repairHeads();
        this.headsRepaired = true;
      }
      const candidates =
        await this.outboxService.dueAggregates(CANDIDATES_PER_POLL);
      const order =
        candidates.length > AGGREGATES_PER_POLL
          ? shuffle([...candidates])
          : candidates;
      let reserved = 0;
      let next = 0;
      let stop: AggregateOutcome | undefined;
      const worker = async (): Promise<void> => {
        while (!this.stopping && !stop && next < order.length) {
          if (reserved >= AGGREGATES_PER_POLL) return;
          reserved += 1;
          const outcome = await this.relayAggregate(order[next++]);
          if (STOPS_POLL.has(outcome)) {
            stop ??= outcome;
            return;
          }
          if (outcome === 'held') reserved -= 1;
          if (outcome === 'drained') full = true;
        }
      };
      await Promise.all(
        Array.from({ length: RELAY_CONCURRENCY }, () => worker()),
      );
      if (stop === 'lease-down') return { full: false };
      // Heartbeat of a poll that could read the outbox and take leases; one
      // that cannot lets it go stale, which is what OutboxRelayStalled
      // watches. An outage of the broker has its own alert.
      this.lastPollGauge.set(Date.now() / 1000);
      if (stop === 'broker-down') return this.brokerDown();
      if (stop) return { full: false };
      // A poll with nothing to publish says nothing about the broker.
      if (this.brokerAnswered) this.brokerRecovered();
      const relayed = reserved;
      if (relayed >= AGGREGATES_PER_POLL) full = true;
    } catch (err) {
      this.logger.error('relay-poll-failed', 'Outbox relay poll failed', err);
      return { full: false };
    }
    return { full: full && !this.stopping };
  }

  /**
   * `held`: another instance holds the lease; `drained`: ROWS_PER_AGGREGATE
   * rows went out and more may be waiting; `lease-down`: leases
   * cannot be taken and the poll should stop.
   */
  private async relayAggregate(aggregateId: string): Promise<AggregateOutcome> {
    let lease: AggregateLease | null;
    try {
      lease = await this.leases.acquire(aggregateId, AGGREGATE_LEASE_TTL_MS);
    } catch (err) {
      // Loud: a failure to take leases is otherwise indistinguishable from
      // "another instance holds the lease", and events pile up unrelayed.
      this.logger.error(
        'relay-lease-failed',
        'Outbox leases cannot be taken; events are not being relayed',
        err,
      );
      return 'lease-down';
    }
    if (!lease) return 'held';

    try {
      for (let i = 0; i < ROWS_PER_AGGREGATE; i += 1) {
        // Shutdown stops between rows, not only between aggregates, so a
        // poll never holds the shutdown for a whole batch of publishes.
        if (this.stopping) return 'relayed';
        const row = await this.outboxService.headOf(aggregateId);
        if (!row || !isDue(row, Date.now())) return 'relayed';
        if (!(await lease.renew(AGGREGATE_LEASE_TTL_MS).catch(() => false))) {
          this.logger.warn(
            'relay-lease-lost',
            'Outbox relay lost an aggregate lease; its rows stay open',
            { 'outbox.aggregate_id': aggregateId },
          );
          return 'relayed';
        }
        const outcome = await this.withRenewal(lease, () => this.publish(row));
        if (outcome === 'messaging-disabled' || outcome === 'broker-down') {
          return outcome;
        }
        if (outcome === 'failed') return 'relayed';
      }
      return 'drained';
    } finally {
      await this.outboxService
        .settleHead(aggregateId)
        .catch((err: unknown) =>
          this.logger.warn(
            'head-settle-failed',
            'Outbox head not updated; the sweep repairs it',
            { 'outbox.aggregate_id': aggregateId },
            err,
          ),
        );
      await lease.release().catch(() => undefined);
    }
  }

  /** Keeps the lease alive while `work` runs. */
  private async withRenewal<T>(
    lease: AggregateLease,
    work: () => Promise<T>,
  ): Promise<T> {
    const heartbeat = setInterval(() => {
      void lease.renew(AGGREGATE_LEASE_TTL_MS).catch(() => false);
    }, LEASE_RENEW_INTERVAL_MS);
    try {
      return await work();
    } finally {
      clearInterval(heartbeat);
    }
  }

  private async publish(row: OutboxDocument): Promise<PublishOutcome> {
    const { event, tenantId, traceparent, tracestate } = eventAttributesOf(row);
    const fields = {
      'outbox.row_id': row._id.toString(),
      'cloudevents.event_id': event.id,
      'outbox.aggregate_id': row.aggregateId,
      'outbox.attempts': (row.attempts ?? 0) + 1,
    };
    const metrics = relayMetrics();
    try {
      await withTimeout(
        runInExtractedContext({ traceparent, tracestate }, { tenantId }, () =>
          this.broker.publish(
            tenantId ? parseTenantId(tenantId) : null,
            row.topic,
            row.payload ?? {},
            { event, key: row.aggregateId },
          ),
        ),
        OUTBOX_PUBLISH_TIMEOUT_MS,
      );
    } catch (err) {
      if (err instanceof CapabilityDisabledError) {
        // Nothing can be published: the rows wait, with their attempts
        // untouched, for messaging to be switched on.
        if (!this.disabledLogged) {
          this.disabledLogged = true;
          this.logger.warn(
            'messaging-disabled',
            'Messaging is disabled; outbox rows stay pending',
          );
        }
        return 'messaging-disabled';
      }
      const kind = classifyFailure(err);
      if (kind === 'infra') {
        // The broker is unreachable: the row keeps its attempts and its
        // place, and the poll stops (the relay backs off).
        metrics.failed.inc({ result: 'unavailable' });
        if (this.brokerDownPolls === 0) {
          this.logger.warn(
            'broker-unavailable',
            'Broker unreachable; outbox rows wait without spending attempts',
            fields,
            err,
          );
        }
        return 'broker-down';
      }
      this.brokerAnswered = true;
      await this.recordFailure(row, err, fields, kind === 'permanent');
      return 'failed';
    }
    this.brokerAnswered = true;
    metrics.published.inc();
    try {
      await this.outboxService.markDispatched(row._id.toString());
    } catch (err) {
      // The event is out; the row stays open and is published again later,
      // which consumers dedup on the event id. It is not a failed attempt.
      this.logger.warn(
        'mark-dispatched-failed',
        'Outbox event published but the row was not marked dispatched; it will be published again',
        fields,
        err,
      );
      return 'failed';
    }
    return 'published';
  }

  private brokerDown(): PollOutcome {
    this.brokerDownPolls += 1;
    if (this.brokerDownPolls === 1) {
      this.logger.error(
        'relay-broker-down',
        'Outbox relay paused: the broker is unreachable; it retries with backoff',
        undefined,
        { 'outbox.backoff_max_ms': BROKER_DOWN_MAX_DELAY_MS },
      );
    }
    return { full: false, brokerDown: true };
  }

  private brokerRecovered(): void {
    if (this.brokerDownPolls === 0) return;
    this.logger.info('relay-broker-recovered', 'Outbox relay resumed', {
      'outbox.paused_polls': this.brokerDownPolls,
    });
    this.brokerDownPolls = 0;
  }

  private async recordFailure(
    row: OutboxDocument,
    err: unknown,
    fields: Record<string, unknown>,
    permanent: boolean,
  ): Promise<void> {
    const message = err instanceof Error ? err.message : String(err);
    let status: OutboxStatus.FAILED | OutboxStatus.DEAD | null;
    try {
      status = await this.outboxService.markFailed(row, message, MAX_ATTEMPTS, {
        permanent,
      });
    } catch (markErr) {
      this.logger.warn(
        'mark-failed-failed',
        'Outbox publish failed and the failure could not be recorded; the row is retried',
        fields,
        markErr,
      );
      return;
    }
    if (status === null) {
      this.logger.warn(
        'publish-failed-stale',
        'Outbox publish failed after the row was already published elsewhere; left as it is',
        fields,
        err,
      );
      return;
    }
    relayMetrics().failed.inc({
      result: status === OutboxStatus.DEAD ? 'dead' : 'failed',
    });
    if (status === OutboxStatus.DEAD) {
      // Needs a human: the aggregate stays blocked until redrive or skip.
      this.logger.error(
        'row-dead',
        permanent
          ? 'Broker rejected the outbox event; the row is DEAD and its aggregate is blocked until redrive or skip'
          : 'Outbox row is DEAD after its last attempt; its aggregate is blocked until redrive or skip',
        err,
        { ...fields, 'outbox.failure': permanent ? 'permanent' : 'exhausted' },
      );
    } else {
      this.logger.warn('publish-failed', 'Outbox publish failed', fields, err);
    }
  }

  /** Run by OutboxSweepJob, which the scheduler enqueues once a minute. */
  async sweep(): Promise<void> {
    if (this.stopping) return;
    try {
      const dead = await this.outboxService.deadLetterExhausted(MAX_ATTEMPTS);
      const backlog = await this.outboxService.countDead();
      const repaired = await this.outboxService.repairHeads();
      if (repaired > 0) {
        this.logger.info('heads-repaired', 'Outbox heads repaired', {
          'outbox.heads_repaired': repaired,
        });
      }
      if (dead > 0 || backlog > 0) {
        this.logger.error(
          'dead-backlog',
          'Outbox has DEAD rows blocking their aggregates',
          undefined,
          {
            'outbox.dead_lettered': dead,
            'outbox.dead_backlog': backlog,
          },
        );
      }
    } catch (err) {
      this.logger.warn('sweep-failed', 'Outbox sweep failed', {}, err);
    }
    await this.publishBacklogGauge();
  }

  /**
   * Exports the backlog as tropis_outbox_backlog_rows{status="..."}: one grouped
   * query per relay instance per minute, so the alert rules in
   * infra/prometheus/alerts.yml cost nothing on the request path.
   */
  private async publishBacklogGauge(): Promise<void> {
    try {
      const counts = await this.outboxService.backlogByStatus();
      for (const [status, count] of Object.entries(counts)) {
        this.rowsGauge.set({ status }, count);
      }
    } catch (err) {
      this.logger.warn(
        'backlog-gauge-failed',
        'Outbox backlog gauge refresh failed',
        {},
        err,
      );
    }
  }
}
