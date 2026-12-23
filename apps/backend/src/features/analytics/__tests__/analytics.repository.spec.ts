import { AppError } from '../../../kernel/errors/app-error';
import { toTenantId } from '../../../kernel/keyspace';
import type { OlapPort } from '../../../infrastructure/olap/olap.port';
import {
  ANALYTICS_EVENTS_TABLE,
  ANALYTICS_MINUTELY_TABLE,
} from '../constants/analytics.constants';
import { AnalyticsRepository } from '../repositories/analytics.repository';

const TENANT = toTenantId('acme');
const EVENT = {
  event_id: 'e1',
  event_type: 'page_view',
  user_id: 'u1',
  payload: '{}',
  ts: 1,
};

describe('AnalyticsRepository.insertEvent', () => {
  it('rejects with a retryable SERVICE_UNAVAILABLE when the OLAP insert fails', async () => {
    const cause = new Error('connection refused');
    const olap = {
      insert: jest.fn().mockRejectedValue(cause),
    } as unknown as OlapPort;
    const repo = new AnalyticsRepository(olap);

    const err = await repo.insertEvent(TENANT, EVENT).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('SERVICE_UNAVAILABLE');
    expect((err as AppError).retryable).toBe(true);
    expect((err as Error).cause).toBe(cause);
  });

  it('inserts the event for the tenant', async () => {
    const insert = jest.fn().mockResolvedValue(undefined);
    const olap = { insert } as unknown as OlapPort;
    await new AnalyticsRepository(olap).insertEvent(TENANT, EVENT);
    expect(insert).toHaveBeenCalledWith(TENANT, ANALYTICS_EVENTS_TABLE, [
      EVENT,
    ]);
  });
});

describe('AnalyticsRepository reads', () => {
  // The per-minute state counts distinct event ids, so at-least-once
  // writers never inflate the numbers; max(ts) is unchanged by a duplicate.
  const capture = () => {
    const query = jest
      .fn<Promise<unknown[]>, [unknown, string, unknown?]>()
      .mockResolvedValue([]);
    return {
      query,
      repo: new AnalyticsRepository({ query } as unknown as OlapPort),
    };
  };

  it('counts from the per-minute aggregate and takes lastSeen from the raw rows', async () => {
    // Arrange
    const query = jest
      .fn<Promise<unknown[]>, [unknown, string, unknown?]>()
      .mockImplementation((_t, sql) =>
        Promise.resolve(
          sql.includes('uniqExactMerge')
            ? [
                { eventType: 'click', count: '2' },
                { eventType: 'page_view', count: '5' },
              ]
            : [
                { eventType: 'page_view', lastSeen: '900' },
                { eventType: 'click', lastSeen: '800' },
              ],
        ),
      );
    const repo = new AnalyticsRepository({ query } as unknown as OlapPort);

    // Act
    const stats = await repo.getStatsByType(120_000, TENANT);

    // Assert
    expect(stats).toEqual([
      { eventType: 'page_view', count: 5, lastSeen: 900 },
      { eventType: 'click', count: 2, lastSeen: 800 },
    ]);
    const sqls = query.mock.calls.map((c) => c[1]);
    expect(
      sqls.some((q) => q.includes(`FROM ${ANALYTICS_MINUTELY_TABLE}`)),
    ).toBe(true);
    expect(
      sqls.some((q) => q.includes(`${ANALYTICS_EVENTS_TABLE} FINAL`)),
    ).toBe(false);
  });

  it('throws SERVICE_UNAVAILABLE instead of zero counts when the stats query fails', async () => {
    // Arrange: a failure used to come back as [] and get cached as real zeros
    const query = jest.fn().mockRejectedValue(new Error('ch down'));
    const repo = new AnalyticsRepository({ query } as unknown as OlapPort);

    // Act
    const err = await repo.getStatsByType(0, TENANT).catch((e: unknown) => e);

    // Assert
    expect((err as AppError).code).toBe('SERVICE_UNAVAILABLE');
  });

  it('throws SERVICE_UNAVAILABLE instead of an empty chart when the per-minute query fails', async () => {
    const query = jest.fn().mockRejectedValue(new Error('ch down'));
    const repo = new AnalyticsRepository({ query } as unknown as OlapPort);
    const err = await repo
      .getMinutelyStats(60, TENANT)
      .catch((e: unknown) => e);
    expect((err as AppError).code).toBe('SERVICE_UNAVAILABLE');
  });

  it('counts distinct event ids per minute', async () => {
    const { query, repo } = capture();
    await repo.getMinutelyStats(60, TENANT);
    expect(query.mock.calls[0][1]).toContain('uniqExactMerge(events)');
  });
});
