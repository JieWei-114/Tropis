import { AppError } from '../../../kernel/errors/app-error';
import { toTenantId } from '../../../kernel/keyspace';
import type { OlapPort } from '../../../infrastructure/olap/olap.port';
import { TRACKING_TABLE } from '../constants/tracking.constants';
import { TrackingRepository } from '../repositories/tracking.repository';

const TENANT = toTenantId('acme');

describe('TrackingRepository reads', () => {
  it('reads the table with FINAL in every query', async () => {
    const query = jest
      .fn<Promise<unknown[]>, [unknown, string, unknown?]>()
      .mockResolvedValue([]);
    const repo = new TrackingRepository({ query } as unknown as OlapPort);

    await repo.getTopPages(7, TENANT);
    await repo.getEventsByName(7, TENANT);
    await repo.getDailyUniques(7, TENANT);
    await repo.getRecent(7, TENANT);
    await repo.getFunnel(7, TENANT);

    const sqls = query.mock.calls.map((c) => c[1]);
    expect(sqls.length).toBeGreaterThanOrEqual(5);
    for (const sql of sqls) {
      expect(sql).toContain(`FROM ${TRACKING_TABLE} FINAL`);
      expect(sql.split(`FROM ${TRACKING_TABLE}`).length).toBe(
        sql.split(`FROM ${TRACKING_TABLE} FINAL`).length,
      );
    }
  });
});

describe('TrackingRepository query cost', () => {
  const repoWith = (rows: (sql: string) => unknown[]) => {
    const query = jest
      .fn<Promise<unknown[]>, [unknown, string, Record<string, unknown>?]>()
      .mockImplementation((_t, sql) => Promise.resolve(rows(sql)));
    return {
      query,
      repo: new TrackingRepository({ query } as unknown as OlapPort),
    };
  };

  // An unbounded ORDER BY timestamp DESC read the whole history.
  it('bounds the recent read to the last day, widening only when it is empty', async () => {
    const full = repoWith(() => [{ eventId: 'e1', timestampMs: '5' }]);
    await expect(full.repo.getRecent(7, TENANT)).resolves.toHaveLength(1);
    expect(full.query.mock.calls[0][1]).toContain('INTERVAL {days:Int32} DAY');
    expect(full.query.mock.calls.map((c) => c[2])).toEqual([{ days: 1 }]);

    const empty = repoWith(() => []);
    await empty.repo.getRecent(7, TENANT);
    expect(empty.query.mock.calls.map((c) => c[2])).toEqual([
      { days: 1 },
      { days: 7 },
    ]);
  });

  it('scans once for all three funnel steps', async () => {
    // Arrange: a CTE referenced by three UNION ALL branches ran three scans
    const { query, repo } = repoWith(() => [{ s1: '9', s2: '4', s3: '1' }]);

    // Act
    const funnel = await repo.getFunnel(7, TENANT);

    // Assert
    expect(funnel).toEqual([
      { step: 'page.view', users: 9 },
      { step: 'nav.click', users: 4 },
      { step: 'user.login', users: 1 },
    ]);
    const sql = query.mock.calls[0][1];
    expect(sql.split('windowFunnel').length - 1).toBe(1);
    expect(sql).not.toContain('UNION ALL');
  });

  it('throws SERVICE_UNAVAILABLE instead of an empty result when a read fails', async () => {
    const query = jest.fn().mockRejectedValue(new Error('ch down'));
    const repo = new TrackingRepository({ query } as unknown as OlapPort);
    const err = await repo.getTopPages(7, TENANT).catch((e: unknown) => e);
    expect((err as AppError).code).toBe('SERVICE_UNAVAILABLE');
  });
});
