import { Injectable, Inject } from '@nestjs/common';
import type { TenantId } from '../../../kernel/keyspace';
import { AppError } from '../../../kernel/errors/app-error';
import { CapabilityDisabledError } from '../../../infrastructure/capability';
import { createLogger } from '../../../kernel/observability/logger';
import {
  OLAP,
  type OlapParams,
  type OlapPort,
} from '../../../infrastructure/olap/olap.port';
import {
  TRACKING_TABLE,
  TRACKING_TOP_PAGES_LIMIT,
  TRACKING_RECENT_LIMIT,
  TRACKING_RECENT_FIRST_DAYS,
} from '../constants/tracking.constants';
import {
  ITrackingRow,
  IPageCount,
  IEventCount,
  IDailyUnique,
  IRecentTrackingEvent,
  IFunnelStep,
} from '../interfaces/tracking.interface';

/**
 * The only layer touching the OLAP store for the tracking module. A failed
 * read throws SERVICE_UNAVAILABLE (logged): an empty result would be shown,
 * and cached, as real zero traffic.
 */
@Injectable()
export class TrackingRepository {
  private readonly logger = createLogger('tracking');

  constructor(@Inject(OLAP) private readonly olap: OlapPort) {}

  async insertEvents(tenantId: TenantId, rows: ITrackingRow[]): Promise<void> {
    if (rows.length === 0) return;
    try {
      // DateTime64(3) accepts epoch ms as a number
      await this.olap.insert(tenantId, TRACKING_TABLE, rows);
    } catch (err) {
      // Loud on purpose: a rejected JSONEachRow batch drops EVERY event in it,
      // and the client already received a 202, so this is silent data loss if
      // it is only logged at warn level.
      this.logger.error('insert-failed', 'Tracking batch insert failed', err, {
        'tracking.events': rows.length,
      });
      throw err instanceof Error ? err : new Error(String(err));
    }
  }

  /**
   * Deletes what the user did while signed in, and what their browsers did
   * signed out (events under the same anonymous id that name no user). Events
   * another user made on a shared browser stay.
   */
  async eraseUser(tenantId: TenantId, userId: string): Promise<void> {
    const browsers = await this.olap.query<{ id: string }>(
      tenantId,
      `SELECT DISTINCT anonymous_id AS id
       FROM ${TRACKING_TABLE}
       WHERE tenant_id = {tenant_id:String}
         AND user_id = {user:String}
         AND anonymous_id != ''`,
      { user: userId },
    );
    // One statement: were the user's rows to go first and the rest to fail, a
    // retry could no longer tell which browsers were theirs.
    await this.olap.deleteRows(
      tenantId,
      TRACKING_TABLE,
      `user_id = {user:String}
         OR (user_id = '' AND has({browsers:Array(String)}, anonymous_id))`,
      { user: userId, browsers: browsers.map((b) => b.id) },
      userId,
    );
  }

  async getTopPages(days: number, tenantId: TenantId): Promise<IPageCount[]> {
    return this.query<IPageCount>(
      `SELECT page, count() AS count
       FROM ${TRACKING_TABLE} FINAL
       -- 'page.view' = TRACKING_EVENTS.PAGE_VIEW in @tropis/shared (docs/tracking-plan.md)
       WHERE tenant_id = {tenant_id:String}
         AND event_name = 'page.view'
         AND timestamp >= now() - INTERVAL {days:Int32} DAY
       GROUP BY page
       ORDER BY count DESC
       LIMIT ${TRACKING_TOP_PAGES_LIMIT}`,
      tenantId,
      { days },
      (r: { page: string; count: string }) => ({
        page: r.page,
        count: Number(r.count),
      }),
    );
  }

  async getEventsByName(
    days: number,
    tenantId: TenantId,
  ): Promise<IEventCount[]> {
    return this.query<IEventCount>(
      `SELECT event_name AS eventName, count() AS count
       FROM ${TRACKING_TABLE} FINAL
       WHERE tenant_id = {tenant_id:String}
         AND timestamp >= now() - INTERVAL {days:Int32} DAY
       GROUP BY event_name
       ORDER BY count DESC`,
      tenantId,
      { days },
      (r: { eventName: string; count: string }) => ({
        eventName: r.eventName,
        count: Number(r.count),
      }),
    );
  }

  async getDailyUniques(
    days: number,
    tenantId: TenantId,
  ): Promise<IDailyUnique[]> {
    return this.query<IDailyUnique>(
      `SELECT toDate(timestamp) AS day, uniq(anonymous_id) AS uniques
       FROM ${TRACKING_TABLE} FINAL
       -- 'poll.answer' has a made-up id for each answer, not a visitor's
       -- (TRACKING_EVENTS.POLL_ANSWER in @tropis/shared)
       WHERE tenant_id = {tenant_id:String}
         AND event_name != 'poll.answer'
         AND timestamp >= now() - INTERVAL {days:Int32} DAY
       GROUP BY day
       ORDER BY day ASC`,
      tenantId,
      { days },
      (r: { day: string; uniques: string }) => ({
        day: r.day,
        uniques: Number(r.uniques),
      }),
    );
  }

  /**
   * The newest events, within the last TRACKING_RECENT_FIRST_DAYS, widened
   * to the insights window only when that day holds none. The sort key is
   * (tenant_id, event_name, timestamp), so an unbounded "newest first"
   * would read every row the tenant ever wrote. The epoch-ms column is
   * aliased `timestampMs`, not `timestamp`: ClickHouse resolves an alias
   * in WHERE, and a `timestamp` alias turned the time bound into a
   * comparison of milliseconds with a date that every row passes.
   */
  async getRecent(
    days: number,
    tenantId: TenantId,
  ): Promise<IRecentTrackingEvent[]> {
    const first = await this.recentWithin(
      Math.min(days, TRACKING_RECENT_FIRST_DAYS),
      tenantId,
    );
    if (first.length || days <= TRACKING_RECENT_FIRST_DAYS) return first;
    return this.recentWithin(days, tenantId);
  }

  private recentWithin(
    days: number,
    tenantId: TenantId,
  ): Promise<IRecentTrackingEvent[]> {
    return this.query<IRecentTrackingEvent>(
      `SELECT
         toString(event_id)            AS eventId,
         event_name                    AS eventName,
         anonymous_id                  AS anonymousId,
         user_id                       AS userId,
         session_id                    AS sessionId,
         page,
         props,
         toUnixTimestamp64Milli(timestamp) AS timestampMs
       FROM ${TRACKING_TABLE} FINAL
       WHERE tenant_id = {tenant_id:String}
         AND timestamp >= now() - INTERVAL {days:Int32} DAY
       ORDER BY timestamp DESC
       LIMIT ${TRACKING_RECENT_LIMIT}`,
      tenantId,
      { days },
      (r: {
        eventId: string;
        eventName: string;
        anonymousId: string;
        userId: string;
        sessionId: string;
        page: string;
        props: string;
        timestampMs: string;
      }) => ({
        eventId: r.eventId,
        eventName: r.eventName,
        anonymousId: r.anonymousId,
        userId: r.userId,
        sessionId: r.sessionId,
        page: r.page,
        props: r.props,
        timestamp: Number(r.timestampMs),
      }),
    );
  }

  // Conversion funnel via ClickHouse windowFunnel: how many anonymous users
  // reached each step (page.view → nav.click → user.login) within a 30-min
  // window. See infra/clickhouse/queries/funnel.sql. One scan: the three
  // step counts come from one SELECT (a CTE referenced three times would be
  // inlined and scanned three times) and are unpivoted here.
  async getFunnel(days: number, tenantId: TenantId): Promise<IFunnelStep[]> {
    const rows = await this.query(
      `SELECT countIf(level >= 1) AS s1,
              countIf(level >= 2) AS s2,
              countIf(level >= 3) AS s3
       FROM (
         SELECT anonymous_id,
                windowFunnel(1800)(
                  toDateTime(timestamp),
                  event_name = 'page.view',
                  event_name = 'nav.click',
                  event_name = 'user.login'
                ) AS level
         FROM ${TRACKING_TABLE} FINAL
         WHERE tenant_id = {tenant_id:String}
           AND timestamp >= now() - INTERVAL {days:Int32} DAY
         GROUP BY anonymous_id
       )`,
      tenantId,
      { days },
      (r: { s1: string; s2: string; s3: string }) => r,
    );
    const counts = rows[0] ?? { s1: '0', s2: '0', s3: '0' };
    return [
      { step: 'page.view', users: Number(counts.s1) },
      { step: 'nav.click', users: Number(counts.s2) },
      { step: 'user.login', users: Number(counts.s3) },
    ];
  }

  private async query<T>(
    query: string,
    tenantId: TenantId,
    params: OlapParams,
    map: (row: never) => T,
  ): Promise<T[]> {
    try {
      const rows = await this.olap.query(tenantId, query, params);
      return rows.map((row) => map(row as never));
    } catch (err) {
      if (err instanceof CapabilityDisabledError) throw err;
      this.logger.warn(
        'query-failed',
        'Tracking query failed; answering UNAVAILABLE',
        { tenantId },
        err,
      );
      throw new AppError('SERVICE_UNAVAILABLE', {
        detail: 'Tracking insights are unavailable',
        cause: err,
      });
    }
  }
}
