import { toTenantId } from '../../../kernel/keyspace';
import type { OlapPort } from '../../../infrastructure/olap/olap.port';
import {
  ANALYTICS_EVENTS_TABLE,
  ANALYTICS_MINUTELY_TABLE,
} from '../constants/analytics.constants';
import { AnalyticsRepository } from '../repositories/analytics.repository';

const TENANT = toTenantId('acme');

describe('AnalyticsRepository reads', () => {
  // The per-minute state counts distinct event ids, so at-least-once
  // writers never inflate the numbers; max(ts) is unchanged by a duplicate.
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

  // A failure used to come back as [] and get cached as real zeros.
  it('throws SERVICE_UNAVAILABLE instead of zero counts when a query fails', async () => {
    const query = jest.fn().mockRejectedValue(new Error('ch down'));
    const repo = new AnalyticsRepository({ query } as unknown as OlapPort);

    for (const read of [
      () => repo.getStatsByType(0, TENANT),
      () => repo.getMinutelyStats(60, TENANT),
    ]) {
      await expect(read()).rejects.toMatchObject({
        code: 'SERVICE_UNAVAILABLE',
      });
    }
  });
});
