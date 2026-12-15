import { AppError } from '../../../common/errors/app-error';
import { toTenantId } from '../../../common/keyspace';
import type { OlapPort } from '../../../infrastructure/olap/olap.port';
import { TRACKING_TABLE } from '../constants/tracking.constants';
import { TrackingRepository } from '../repositories/tracking.repository';

const TENANT = toTenantId('acme');

describe('TrackingRepository reads', () => {
  // TRACKING_TABLE deduplicates by event_id only when parts merge; without
  // FINAL a retried batch that is not merged yet would count twice.
  it.each([
    ['getTopPages', (r: TrackingRepository) => r.getTopPages(7, TENANT)],
    [
      'getEventsByName',
      (r: TrackingRepository) => r.getEventsByName(7, TENANT),
    ],
    [
      'getDailyUniques',
      (r: TrackingRepository) => r.getDailyUniques(7, TENANT),
    ],
    ['getRecent', (r: TrackingRepository) => r.getRecent(7, TENANT)],
    ['getFunnel', (r: TrackingRepository) => r.getFunnel(7, TENANT)],
  ])('%s reads the table with FINAL', async (_name, read) => {
    // Arrange
    const query = jest
      .fn<Promise<unknown[]>, [unknown, string, unknown?]>()
      .mockResolvedValue([]);
    const repo = new TrackingRepository({ query } as unknown as OlapPort);

    // Act
    await read(repo);

    // Assert
    const sql = query.mock.calls[0][1];
    expect(sql).toContain(`FROM ${TRACKING_TABLE} FINAL`);
    expect(sql.split(`FROM ${TRACKING_TABLE}`).length).toBe(
      sql.split(`FROM ${TRACKING_TABLE} FINAL`).length,
    );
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

  it('bounds the recent read to the last day when it has events', async () => {
    // Arrange: an unbounded ORDER BY timestamp DESC read the whole history
    const { query, repo } = repoWith(() => [
      { eventId: 'e1', timestampMs: '5' },
    ]);

    // Act
    const recent = await repo.getRecent(7, TENANT);

    // Assert
    expect(recent).toHaveLength(1);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][1]).toContain('INTERVAL {days:Int32} DAY');
    expect(query.mock.calls[0][2]).toEqual({ days: 1 });
  });

  it('widens the recent read to the insights window only when the last day is empty', async () => {
    const { query, repo } = repoWith(() => []);
    await repo.getRecent(7, TENANT);
    expect(query.mock.calls.map((c) => c[2])).toEqual([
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
