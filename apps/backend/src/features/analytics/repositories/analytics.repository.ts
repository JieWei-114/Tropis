import { Injectable, Inject } from '@nestjs/common';
import { AppError } from '../../../kernel/errors/app-error';
import type { TenantId } from '../../../kernel/keyspace';
import { createLogger } from '../../../kernel/observability/logger';
import { OLAP, type OlapPort } from '../../../infrastructure/olap/olap.port';
import type { AnalyticsEventType } from '@tropis/shared';
import {
  ANALYTICS_EVENTS_TABLE,
  ANALYTICS_MINUTELY_TABLE,
} from '../constants/analytics.constants';
import {
  EventFilter,
  EventPosition,
  IEventLog,
  IEventTypeStat,
  IMinutelyStat,
} from '../interfaces/analytics.interface';

@Injectable()
export class AnalyticsRepository {
  private readonly logger = createLogger('analytics');

  constructor(@Inject(OLAP) private readonly olap: OlapPort) {}

  async insertEvent(
    tenantId: TenantId,
    event: {
      event_id: string;
      event_type: string;
      user_id: string;
      payload: string;
      ts: number;
    },
  ): Promise<void> {
    try {
      await this.olap.insert(tenantId, ANALYTICS_EVENTS_TABLE, [event]);
    } catch (err) {
      throw new AppError('SERVICE_UNAVAILABLE', {
        detail: 'Analytics event insert failed',
        cause: err,
      });
    }
  }

  /**
   * Deletes the events recorded about a user. The per-minute counts stay:
   * they hold event ids only.
   */
  eraseUser(tenantId: TenantId, userId: string): Promise<void> {
    return this.olap.deleteRows(
      tenantId,
      ANALYTICS_EVENTS_TABLE,
      'user_id = {user:String}',
      { user: userId },
      userId,
    );
  }

  /**
   * Per-type counts and last-seen time of one tenant since `fromMs`.
   *
   * The tenant filter is not optional: results are cached per tenant
   * (ANALYTICS_STATS_CACHE), so an unfiltered query would put the whole
   * cluster's counts into every tenant's cache entry. The OLAP port binds
   * tenant_id and rejects a query without it; it leads both tables' keys, so
   * only that tenant's granules are read.
   *
   * Counts come from the per-minute aggregate (distinct event ids per
   * minute; one row per tenant, minute and type, however many events),
   * over the minutes since the one `fromMs` falls in, so the window starts
   * on a minute boundary. lastSeen is max(ts) over the raw rows of that
   * window: a replayed duplicate has the same ts, so it needs no FINAL, and
   * the read touches only the two sort-key columns. Both are exact. A failed
   * query throws SERVICE_UNAVAILABLE, so the caller caches nothing.
   */
  async getStatsByType(
    fromMs: number,
    tenantId: TenantId,
  ): Promise<IEventTypeStat[]> {
    try {
      const [counts, lastSeen] = await Promise.all([
        this.olap.query<{ eventType: string; count: string }>(
          tenantId,
          `
            SELECT event_type AS eventType, uniqExactMerge(events) AS count
            FROM ${ANALYTICS_MINUTELY_TABLE}
            WHERE tenant_id = {tenant_id:String}
              AND window_start >= toStartOfMinute(toDateTime(intDiv({from:Int64}, 1000)))
            GROUP BY event_type
          `,
          { from: fromMs },
        ),
        this.olap.query<{ eventType: string; lastSeen: string }>(
          tenantId,
          `
            SELECT event_type AS eventType, max(ts) AS lastSeen
            FROM ${ANALYTICS_EVENTS_TABLE}
            WHERE tenant_id = {tenant_id:String}
              AND ts >= intDiv({from:Int64}, 60000) * 60000
            GROUP BY event_type
          `,
          { from: fromMs },
        ),
      ]);
      const seen = new Map(
        lastSeen.map((r) => [r.eventType, Number(r.lastSeen)]),
      );
      return counts
        .map((r) => ({
          eventType: r.eventType,
          count: Number(r.count),
          lastSeen: seen.get(r.eventType) ?? 0,
        }))
        .sort(
          (a, b) => b.count - a.count || a.eventType.localeCompare(b.eventType),
        );
    } catch (err) {
      this.logger.warn(
        'stats-query-failed',
        'Analytics stats query failed; answering UNAVAILABLE',
        { tenantId },
        err,
      );
      throw new AppError('SERVICE_UNAVAILABLE', {
        detail: 'Analytics stats are unavailable',
        cause: err,
      });
    }
  }

  /**
   * One tenant's events since `fromMs`, newest first, at most `limit`,
   * continuing after `after`.
   *
   * The position is the sort key itself (ts, then event_id for events of the
   * same millisecond), not an offset: a deep page reads no more than the
   * first, and events that arrive meanwhile move nothing. `fromMs` keeps
   * FINAL, which merges at read time, to the partitions it needs.
   */
  async listEvents(
    tenantId: TenantId,
    { eventType, userId }: EventFilter,
    fromMs: number,
    limit: number,
    after?: EventPosition,
  ): Promise<IEventLog[]> {
    try {
      const rows = await this.olap.query<{
        eventId: string;
        eventType: string;
        userId: string;
        payload: string;
        at: string;
      }>(
        tenantId,
        `
          SELECT event_id AS eventId, event_type AS eventType,
                 user_id AS userId, payload, ts AS at
          FROM ${ANALYTICS_EVENTS_TABLE} FINAL
          WHERE tenant_id = {tenant_id:String}
            AND ts >= {from:Int64}
            ${eventType ? 'AND event_type = {type:String}' : ''}
            ${userId ? 'AND user_id = {user:String}' : ''}
            ${after ? 'AND ts <= {ts:Int64} AND (ts, event_id) < ({ts:Int64}, {id:String})' : ''}
          ORDER BY ts DESC, event_id DESC
          LIMIT {limit:UInt32}
        `,
        {
          from: fromMs,
          limit,
          ...(eventType ? { type: eventType } : {}),
          ...(userId ? { user: userId } : {}),
          ...(after ? { ts: after.ts, id: after.eventId } : {}),
        },
      );
      return rows.map((r) => ({
        eventId: r.eventId,
        eventType: r.eventType as AnalyticsEventType,
        userId: r.userId,
        metadata: parsePayload(r.payload),
        timestamp: Number(r.at),
      }));
    } catch (err) {
      this.logger.warn(
        'events-query-failed',
        'Analytics events query failed; answering UNAVAILABLE',
        { tenantId },
        err,
      );
      throw new AppError('SERVICE_UNAVAILABLE', {
        detail: 'Analytics events are unavailable',
        cause: err,
      });
    }
  }

  /**
   * Per-minute counts for one tenant. See getStatsByType on the filter; a
   * failed query throws SERVICE_UNAVAILABLE rather than an empty chart.
   */
  async getMinutelyStats(
    minutes = 60,
    tenantId: TenantId,
  ): Promise<IMinutelyStat[]> {
    try {
      const rows = await this.olap.query<{
        windowMs: string;
        eventType: string;
        count: string;
      }>(
        tenantId,
        `
          SELECT
            toUnixTimestamp(window_start) * 1000 AS windowMs,
            event_type                           AS eventType,
            uniqExactMerge(events)               AS count
          FROM ${ANALYTICS_MINUTELY_TABLE}
          WHERE tenant_id = {tenant_id:String}
            AND window_start >= now() - INTERVAL {minutes:Int32} MINUTE
          GROUP BY window_start, event_type
          ORDER BY window_start ASC
        `,
        { minutes },
      );
      return rows.map((r) => ({
        windowMs: Number(r.windowMs),
        eventType: r.eventType,
        count: Number(r.count),
      }));
    } catch (err) {
      this.logger.warn(
        'minutely-query-failed',
        'Analytics per-minute query failed; answering UNAVAILABLE',
        { tenantId },
        err,
      );
      throw new AppError('SERVICE_UNAVAILABLE', {
        detail: 'Analytics per-minute stats are unavailable',
        cause: err,
      });
    }
  }
}

/** The stored metadata; one unreadable row must not fail its whole page. */
function parsePayload(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text || '{}');
    return typeof value === 'object' && value !== null
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}
