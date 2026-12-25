import { create, toJsonString } from '@bufbuild/protobuf';
import { timestampNow } from '@bufbuild/protobuf/wkt';
import { RealtimeEventSchema } from '../../gen/realtime/v1/realtime_pb';
import type { TenantId } from '../../kernel/keyspace';
import { createLogger } from '../../kernel/observability';
import type {
  FeedMessage,
  FeedSubscription,
  RealtimeFeed,
  RealtimePayload,
} from './realtime.port';

/** One event as the store keeps it. */
export interface FeedEntry {
  id: string;
  rooms: readonly string[];
  /** RealtimeEvent as protobuf JSON without its id, which the store assigns. */
  event: string;
}

/** What a store can say about the past of a tenant's feed. */
export interface FeedHistory {
  /** The newest position, valid to resume from even when nothing was published. */
  position(tenantId: TenantId): Promise<string>;
  /** The entries after a position; null when some are no longer kept. */
  after(tenantId: TenantId, id: string): Promise<FeedEntry[] | null>;
}

/** The stored form of a payload. */
export const encodeEvent = (payload: RealtimePayload): string =>
  toJsonString(
    RealtimeEventSchema,
    create(RealtimeEventSchema, { createTime: timestampNow(), payload }),
  );

const withId = (id: string, event: string): string =>
  `{"id":"${id}",${event.slice(1)}`;

const resyncAt = (id: string): FeedMessage => ({
  id,
  data: withId(id, `{"resync":{}}`),
});

const POSITION = /^\d{1,16}-\d{1,16}$/;

/** Orders two positions (`<milliseconds>-<sequence>`, as Redis streams number entries). */
export function comparePositions(a: string, b: string): number {
  const [aMs, aSeq] = a.split('-').map(Number);
  const [bMs, bSeq] = b.split('-').map(Number);
  return aMs - bMs || aSeq - bSeq;
}

interface Subscriber {
  rooms: ReadonlySet<string>;
  position: string;
  /** Entries that arrived while its past is being read; null once it is live. */
  held: FeedEntry[] | null;
  deliver: (message: FeedMessage) => void;
}

interface TenantFeed {
  subscribers: Set<Subscriber>;
  /** Newest entry this process received. */
  seen: string | null;
  /** Entries that arrived while a gap is being filled. */
  held: FeedEntry[] | null;
}

/**
 * One process's side of the feed: the store tells it each entry once
 * (dispatch), and it hands the entry to the subscribers whose rooms it was
 * published to. Joining the live entries to the past is done here, the same
 * way for every store: hold what arrives, read the past, deliver it, then
 * deliver what was held and is newer.
 */
export class FeedHub implements Pick<RealtimeFeed, 'subscribe'> {
  private readonly logger = createLogger('realtime');
  private readonly tenants = new Map<TenantId, TenantFeed>();

  constructor(private readonly history: FeedHistory) {}

  dispatch(tenantId: TenantId, entry: FeedEntry): void {
    const feed = this.tenants.get(tenantId);
    if (!feed) return;
    if (feed.held) {
      feed.held.push(entry);
      return;
    }
    feed.seen = entry.id;
    let message: FeedMessage | undefined;
    for (const subscriber of feed.subscribers) {
      if (subscriber.held) subscriber.held.push(entry);
      else {
        message ??= { id: entry.id, data: withId(entry.id, entry.event) };
        offer(subscriber, entry, message);
      }
    }
  }

  async subscribe(
    tenantId: TenantId,
    options: { rooms: readonly string[]; after?: string },
    deliver: (message: FeedMessage) => void,
  ): Promise<FeedSubscription> {
    let feed = this.tenants.get(tenantId);
    if (!feed) {
      feed = { subscribers: new Set(), seen: null, held: null };
      this.tenants.set(tenantId, feed);
    }
    const subscriber: Subscriber = {
      rooms: new Set(options.rooms),
      position: '0-0',
      held: [],
      deliver,
    };
    feed.subscribers.add(subscriber);
    try {
      const { after } = options;
      const past =
        after !== undefined && POSITION.test(after)
          ? await this.history.after(tenantId, after)
          : null;
      if (past) {
        subscriber.position = after!;
        for (const entry of past) offer(subscriber, entry);
      } else {
        subscriber.position = await this.history.position(tenantId);
        if (after !== undefined) deliver(resyncAt(subscriber.position));
      }
    } catch (err) {
      this.remove(tenantId, subscriber);
      throw err;
    }
    // Synchronous from here on, so nothing can arrive in between.
    feed.seen ??= subscriber.position;
    const held = subscriber.held ?? [];
    subscriber.held = null;
    for (const entry of held) offer(subscriber, entry);

    return {
      get position() {
        return subscriber.position;
      },
      setRooms: (rooms) => {
        subscriber.rooms = new Set(rooms);
      },
      close: () => this.remove(tenantId, subscriber),
    };
  }

  /**
   * Called when the connection to the store came back: what was published
   * meanwhile was not dispatched, so it is read and delivered now. Clients
   * whose gap cannot be filled are told to resync.
   */
  async catchUp(): Promise<void> {
    await Promise.all(
      [...this.tenants].map(async ([tenantId, feed]) => {
        if (feed.held || feed.seen === null) return;
        feed.held = [];
        const { seen } = feed;
        let past: FeedEntry[] | null = null;
        let position = seen;
        try {
          past = await this.history.after(tenantId, seen);
          if (!past) position = await this.history.position(tenantId);
        } catch (err) {
          this.logger.warn(
            'catch-up-failed',
            'Events published during an outage could not be read; clients refetch',
            { tenantId },
            err,
          );
        }
        const held = feed.held;
        feed.held = null;
        if (!past) {
          feed.seen = position;
          for (const subscriber of feed.subscribers) {
            if (subscriber.held) continue;
            subscriber.position = position;
            subscriber.deliver(resyncAt(position));
          }
        }
        for (const entry of [...(past ?? []), ...held]) {
          this.dispatch(tenantId, entry);
        }
      }),
    );
  }

  private remove(tenantId: TenantId, subscriber: Subscriber): void {
    const feed = this.tenants.get(tenantId);
    if (!feed) return;
    feed.subscribers.delete(subscriber);
    if (feed.subscribers.size === 0) this.tenants.delete(tenantId);
  }
}

/** Delivers an entry the subscriber is not past and listens for. */
function offer(
  subscriber: Subscriber,
  entry: FeedEntry,
  message?: FeedMessage,
): void {
  if (comparePositions(entry.id, subscriber.position) <= 0) return;
  subscriber.position = entry.id;
  if (!entry.rooms.some((room) => subscriber.rooms.has(room))) return;
  subscriber.deliver(
    message ?? { id: entry.id, data: withId(entry.id, entry.event) },
  );
}
