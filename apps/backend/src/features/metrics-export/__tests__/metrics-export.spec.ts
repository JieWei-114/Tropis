import { readFileSync } from 'fs';
import { join } from 'path';
import {
  CapabilityDisabledError,
  CapabilityUnavailableError,
} from '../../../infrastructure/capability';
import { JobInterruptedError } from '../../../infrastructure/jobs/jobs.port';
import { toTenantId } from '../../../kernel/keyspace';
import {
  EXPORT_ATTEMPTS,
  EXPORT_MAX_ROWS,
  EXPORT_WAIT_MAX_MS,
  JOB_MAKE_EXPORT,
  METRIC_TABLES,
  type ExportMetric,
} from '../constants/metrics-export.constants';
import { MetricsAdminRpcController } from '../controllers/metrics-admin.rpc.controller';
import { MetricsExportJob } from '../processors/metrics-export.job';
import { MetricsExportMakerService } from '../services/metrics-export-maker.service';
import { MetricsExportsService } from '../services/metrics-exports.service';
import { toCsv } from '../utils/export-file';

/** What needs no store. The whole way is in test/integration/features/metrics-export. */
const ACME = toTenantId('acme');
const ID = '64b7f0c2a1b2c3d4e5f60718';

describe('MetricsExportJob', () => {
  function setup(createdAt = new Date()) {
    const wanted = {
      id: ID,
      metric: 'signup_funnel',
      firstDay: '2026-01-01',
      lastDay: '2026-01-31',
      status: 'pending',
      createdAt,
      expireAt: new Date(Date.now() + 1000),
    };
    const exports = {
      findExport: jest.fn().mockResolvedValue(wanted),
      finish: jest.fn().mockResolvedValue(undefined),
    };
    const warehouse = { read: jest.fn().mockResolvedValue([]) };
    const objects = { put: jest.fn().mockResolvedValue({}) };
    const jobs = { enqueue: jest.fn().mockResolvedValue({}) };
    const job = new MetricsExportJob(
      new MetricsExportMakerService(
        exports as never,
        warehouse as never,
        objects as never,
        jobs as never,
      ),
    );
    const run = (attemptsMade = 0, signal?: AbortSignal) =>
      job.process({
        id: 'j1',
        name: JOB_MAKE_EXPORT,
        data: { exportId: ID },
        tenantId: ACME,
        attemptsMade,
        signal,
      });
    return { exports, warehouse, objects, run };
  }
  const failed = [ACME, ID, { status: 'failed' }];

  it('tries again after a failure, and says so after the last', async () => {
    const { exports, warehouse, run } = setup();
    warehouse.read.mockRejectedValue(new Error('syntax'));

    await expect(run(0)).rejects.toThrow('syntax');
    expect(exports.finish).not.toHaveBeenCalled();
    await run(EXPORT_ATTEMPTS - 1);

    expect(exports.finish.mock.calls).toEqual([failed]);
  });

  it('is not failed by a shutdown, not even on its last attempt', async () => {
    const { exports, warehouse, run } = setup();
    const stop = new JobInterruptedError();
    warehouse.read.mockRejectedValue(stop);

    const last = run(EXPORT_ATTEMPTS - 1, AbortSignal.abort(stop));

    await expect(last).rejects.toBe(stop);
    expect(exports.finish).not.toHaveBeenCalled();
  });

  it('waits for a lake that is off, but not for ever', async () => {
    const off = new CapabilityUnavailableError('warehouse');
    const fresh = setup();
    fresh.warehouse.read.mockRejectedValue(off);
    await expect(fresh.run(EXPORT_ATTEMPTS)).rejects.toBe(off);

    const old = setup(new Date(Date.now() - EXPORT_WAIT_MAX_MS));
    old.warehouse.read.mockRejectedValue(off);
    await old.run();
    expect(old.exports.finish.mock.calls).toEqual([failed]);
  });

  it('fails at once where there is no warehouse', async () => {
    const { exports, warehouse, run } = setup();
    warehouse.read.mockRejectedValue(new CapabilityDisabledError('warehouse'));
    await run();
    expect(exports.finish.mock.calls).toEqual([failed]);
  });

  it('never hands out a file that lacks its end', async () => {
    const { warehouse, objects, run } = setup();
    warehouse.read.mockResolvedValue(
      Array.from({ length: EXPORT_MAX_ROWS + 1 }, () => ['2026-01-01']),
    );
    await expect(run()).rejects.toThrow('rows');
    expect(objects.put).not.toHaveBeenCalled();
  });
});

describe('MetricsExportsService', () => {
  it.each([
    ['2026-02-30', '2026-03-01', 'first_day'],
    ['2026-01-01', '2026-13-01', 'last_day'],
    ['2026-01-02', '2026-01-01', 'last_day'],
    ['2025-01-01', '2026-01-02', 'last_day'],
  ])('refuses the period %s to %s', async (firstDay, lastDay, field) => {
    const none = {} as never;
    const service = new MetricsExportsService(none, none, none);
    await expect(
      service.create({
        tenantId: ACME,
        actorId: 'u1',
        metric: 'signup_funnel',
        firstDay,
        lastDay,
        idempotencyKey: '',
      }),
    ).rejects.toMatchObject({ fieldViolations: [{ field }] });
  });

  const kept = {
    id: ID,
    metric: 'signup_funnel',
    firstDay: '2026-01-01',
    lastDay: '2026-01-31',
    status: 'pending',
    createdBy: 'u1',
    createdAt: new Date(),
    expireAt: new Date(Date.now() + 60_000),
  };
  /** The API over a store that holds `row`. */
  function api(row: object) {
    const exports = {
      createOnce: jest.fn().mockResolvedValue(row),
      findExport: jest.fn().mockResolvedValue(row),
    };
    const jobs = { enqueue: jest.fn().mockResolvedValue({}) };
    const objects = { presignedGet: jest.fn().mockResolvedValue('https://f') };
    const controller = new MetricsAdminRpcController(
      new MetricsExportsService(
        exports as never,
        jobs as never,
        objects as never,
      ),
      { caller: () => ({ tenantId: ACME, sub: 'u1' }) } as never,
    );
    const create = (metric = kept.metric) =>
      controller.createMetricsExport(
        { ...kept, metric, idempotencyKey: 'k' } as never,
        {} as never,
      );
    const get = () =>
      controller.getMetricsExport({ id: ID } as never, {} as never);
    return { create, get, jobs, objects };
  }

  it('makes one job of a request sent twice', async () => {
    const { create, jobs } = api(kept);

    await create();
    await expect(create()).resolves.toMatchObject({ id: ID, rowCount: 0 });

    const ids = jobs.enqueue.mock.calls.map((call: unknown[]) => call[4]);
    expect(ids).toEqual([{ jobId: `make-${ID}` }, { jobId: `make-${ID}` }]);
  });

  it('refuses a key that was used for another export', async () => {
    const { create, jobs } = api(kept);
    await expect(create('daily_active_users')).rejects.toMatchObject({
      fieldViolations: [{ field: 'idempotency_key' }],
    });
    expect(jobs.enqueue).not.toHaveBeenCalled();
  });

  it('gives the link only once the file is there, and none after its time', async () => {
    await expect(api(kept).get()).resolves.toMatchObject({ downloadUrl: '' });
    await expect(
      api({ ...kept, status: 'ready', rowCount: 3 }).get(),
    ).resolves.toMatchObject({ downloadUrl: 'https://f', rowCount: 3 });
    await expect(
      api({ ...kept, status: 'ready', expireAt: new Date(0) }).get(),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('the file', () => {
  it('quotes what CSV needs quoted, and runs no formula', () => {
    expect(
      toCsv(
        ['day', 'event', 'events'],
        [
          ['2026-01-01', 'a "b", c', 3],
          ['2026-01-02', '=1+1', null],
        ],
      ),
    ).toBe(
      `day,event,events\r\n2026-01-01,"a ""b"", c",3\r\n2026-01-02,'=1+1,\r\n`,
    );
  });

  // The models are dbt's: a column renamed there would fail every export.
  it.each(Object.keys(METRIC_TABLES) as ExportMetric[])(
    'asks %s for columns its model has',
    (metric) => {
      const root = join(__dirname, '../../../../../..');
      const model = readFileSync(
        join(root, `data/dbt/models/gold/${metric}.sql`),
        'utf8',
      );
      const answer = model.slice(model.lastIndexOf('\nselect'));
      const { columns, dayColumn } = METRIC_TABLES[metric];
      expect(columns).toContain(dayColumn);
      for (const column of columns) {
        expect(metric === 'events_per_tenant' ? model : answer).toMatch(
          new RegExp(`\\b${column}\\b`),
        );
      }
    },
  );
});
