import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import {
  canonicalEventType,
  EVENT_TYPES,
  USER_EVENTS_TOPIC,
  type UserEventData,
} from '@tropis/contracts-events';
import { createLogger } from '../../../kernel/observability/logger';
import {
  EventConsumer,
  type ConsumedEvent,
  type ConsumerHandle,
} from '../../../infrastructure/messaging/event-consumer';
import {
  MEMBERSHIP_GRAPH_EVENT_SEEN,
  MEMBERSHIP_GRAPH_SUBSCRIPTION,
} from '../constants/membership-graph.constants';
import { MembershipGraphService } from '../services/membership-graph.service';

const PROJECTED: ReadonlySet<string> = new Set([
  EVENT_TYPES.USER_CREATED,
  EVENT_TYPES.USER_UPDATED,
  EVENT_TYPES.USER_DELETED,
  EVENT_TYPES.USER_ERASED,
]);

/**
 * Consumes identity.user.created / updated / deleted (the shared user
 * events contract, legacy names included) on its own key_shared subscription and projects them
 * into the membership graph, once per envelope id. When the graph capability
 * is disabled it does not subscribe at all.
 *
 * Version-safe, so order is not needed for correctness: every write is a
 * MERGE (set union, applied twice or late changes nothing) and removal is a
 * terminal tombstone, so an event that arrives after the removal (a
 * redelivery after a crash, an operator's DLQ redrive) is ignored.
 */
/** Ceiling of the wait between tries to create the graph constraints. */
const SCHEMA_RETRY_MAX_MS = 60_000;

@Injectable()
export class MembershipGraphProcessor implements OnModuleInit, OnModuleDestroy {
  private readonly logger = createLogger('membership-graph');
  private subscription: ConsumerHandle | null = null;
  private schemaRetry: NodeJS.Timeout | undefined;
  private destroyed = false;

  constructor(
    private readonly membership: MembershipGraphService,
    private readonly consumer: EventConsumer,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!(await this.membership.isEnabled())) {
      this.logger.info(
        'projection-disabled',
        'Graph capability disabled; membership projection not started',
      );
      return;
    }
    await this.startWhenSchemaReady(0);
  }

  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    clearTimeout(this.schemaRetry);
    await this.subscription?.close();
  }

  /**
   * Subscribes once the graph's uniqueness constraints exist, so no MERGE
   * runs against an unconstrained graph. Idempotent, so every replica runs
   * it at boot; until the single migration runner covers the graph store this
   * is where its schema lives. A failure (Neo4j down, or duplicates already
   * in the graph) does not stop the worker: the projection stays off, the
   * error is logged on every try, and it is tried again with a capped
   * backoff, so the rest of the worker keeps running and the projection
   * starts by itself once the graph is fixed.
   */
  private async startWhenSchemaReady(attempt: number): Promise<void> {
    if (this.destroyed) return;
    try {
      await this.membership.ensureSchema();
    } catch (err) {
      const delayMs = Math.min(SCHEMA_RETRY_MAX_MS, 1000 * 2 ** attempt);
      this.logger.error(
        'schema-failed',
        'Graph constraints could not be created; membership projection waits and retries',
        err,
        { 'retry.attempt': attempt + 1, 'retry.delay_ms': delayMs },
      );
      this.schemaRetry = setTimeout(
        () => void this.startWhenSchemaReady(attempt + 1),
        delayMs,
      );
      return;
    }
    this.subscription = this.consumer.start<Partial<UserEventData>>({
      topic: USER_EVENTS_TOPIC,
      subscription: MEMBERSHIP_GRAPH_SUBSCRIPTION,
      type: 'key_shared',
      module: 'membership-graph',
      handle: (event) => this.handle(event),
    });
  }

  /** Exposed for tests; the broker calls it through the subscription. */
  async handle({
    data,
    envelope,
    tenantId,
  }: ConsumedEvent<Partial<UserEventData>>): Promise<void> {
    const fields = {
      'cloudevents.event_id': envelope.id,
      'cloudevents.event_type': envelope.type,
    };
    const type = canonicalEventType(envelope.type);
    if (!PROJECTED.has(type)) {
      this.logger.warn(
        'event-type-ignored',
        'User event type outside the membership projection; acked without effect',
        fields,
      );
      return;
    }
    const userId =
      typeof data.userId === 'string' ? data.userId : envelope.subject;
    if (typeof userId !== 'string' || !userId) {
      this.logger.warn(
        'event-without-user',
        'User event names no user; acked without effect',
        fields,
      );
      return;
    }
    const invitedBy =
      'invitedBy' in data && typeof data.invitedBy === 'string'
        ? data.invitedBy || undefined
        : undefined;

    await this.consumer.once(
      MEMBERSHIP_GRAPH_EVENT_SEEN.global(envelope.id),
      async () => {
        // Erased: the node holds the id only and was removed when the user was
        // deleted; done again for a graph restored from a backup.
        if (
          type === EVENT_TYPES.USER_DELETED ||
          type === EVENT_TYPES.USER_ERASED
        ) {
          await this.membership.removeMember(tenantId, userId);
          this.logger.info('member-removed', 'Member removed from the graph', {
            ...fields,
            'user.id': userId,
          });
          return;
        }
        const applied = await this.membership.recordMember(tenantId, {
          userId,
          invitedBy,
        });
        if (!applied) {
          this.logger.info(
            'event-after-removal',
            'Event for a removed member ignored',
            { ...fields, 'user.id': userId },
          );
        }
      },
    );
  }
}
