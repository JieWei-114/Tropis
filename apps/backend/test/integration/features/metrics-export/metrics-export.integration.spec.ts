/**
 * An export from the request to the downloaded file, against a real MongoDB,
 * Trino and object store; only the queue is played by hand.
 */
import { ConfigModule } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import {
  MongoDBContainer,
  type StartedMongoDBContainer,
} from '@testcontainers/mongodb';
import { JOB_DELETE_FILE } from '../../../../src/features/metrics-export/constants/metrics-export.constants';
import { MetricsExportJob } from '../../../../src/features/metrics-export/processors/metrics-export.job';
import { MetricsExportsRepository } from '../../../../src/features/metrics-export/repositories/metrics-exports.repository';
import {
  MetricsExportDoc,
  MetricsExportSchema,
} from '../../../../src/features/metrics-export/schemas/metrics-export.schema';
import { MetricsExportMakerService } from '../../../../src/features/metrics-export/services/metrics-export-maker.service';
import {
  MetricsExportsService,
  type MetricsExportCommand,
} from '../../../../src/features/metrics-export/services/metrics-exports.service';
import { CapabilityUnavailableError } from '../../../../src/infrastructure/capability';
import { JOBS } from '../../../../src/infrastructure/jobs/jobs.port';
import { S3ObjectsAdapter } from '../../../../src/infrastructure/objects/adapters/s3/s3-objects.adapter';
import { OBJECTS } from '../../../../src/infrastructure/objects/objects.port';
import { TrinoWarehouseAdapter } from '../../../../src/infrastructure/warehouse/adapters/trino/trino-warehouse.adapter';
import {
  WAREHOUSE,
  type WarehouseRead,
} from '../../../../src/infrastructure/warehouse/warehouse.port';
import { toTenantId, type TenantId } from '../../../../src/kernel/keyspace';
import {
  freePort,
  readyOrStop,
  startContainer,
  waitUntil,
  type StartedContainer,
} from '../../../support/containers';
import { describeWithDocker } from '../../../support/docker';

jest.setTimeout(300_000);

const ACME = toTenantId('acme');
const GLOBEX = toTenantId('globex');

/** Runs a statement to its end, as the table's owner would. */
async function sql(url: string, statement: string): Promise<void> {
  let page = (await (
    await fetch(`${url}/v1/statement`, {
      method: 'POST',
      headers: { 'X-Trino-User': 'dbt' },
      body: statement,
    })
  ).json()) as { nextUri?: string; error?: { message: string } };
  while (page.nextUri) {
    page = (await (await fetch(page.nextUri)).json()) as typeof page;
  }
  if (page.error) throw new Error(page.error.message);
}

describeWithDocker('Metrics export (integration)')(
  'Metrics export (integration)',
  () => {
    let mongo: StartedMongoDBContainer;
    let trino: StartedContainer;
    let store: StartedContainer;
    let warehouse: TrinoWarehouseAdapter;
    let moduleRef: TestingModule;
    let service: MetricsExportsService;
    let job: MetricsExportJob;
    const queued: { tenantId: TenantId; name: string; data: never }[] = [];

    const command: MetricsExportCommand = {
      tenantId: ACME,
      actorId: 'admin-1',
      metric: 'events_per_tenant',
      firstDay: '2026-01-02',
      lastDay: '2026-01-03',
      idempotencyKey: 'k1',
    };
    const runQueued = async (name: string) => {
      for (const { tenantId, data } of queued.filter((q) => q.name === name)) {
        await job.process({
          id: '1',
          name,
          data,
          tenantId,
          attemptsMade: 0,
        });
      }
    };

    beforeAll(async () => {
      trino = startContainer({
        image: 'trinodb/trino:484',
        label: 'trino',
        ports: [8080],
        env: { CATALOG_MANAGEMENT: 'dynamic' },
      });
      store = startContainer({
        image: 'chrislusf/seaweedfs:4.59',
        label: 'seaweedfs-export',
        ports: [8333],
        env: { AWS_ACCESS_KEY_ID: 'it', AWS_SECRET_ACCESS_KEY: 'it-secret' },
        command: ['mini', '-dir=/data'],
      });
      const url = `http://${trino.host}:${trino.port(8080)}`;
      warehouse = new TrinoWarehouseAdapter({ url, user: 'tropis' });
      const objects = new S3ObjectsAdapter({
        endPoint: store.host,
        port: store.port(8333),
        useSSL: false,
        accessKey: 'it',
        secretKey: 'it-secret',
        region: 'us-east-1',
        bucket: 'exports',
      });
      const up = async (port: { health(): Promise<{ status: string }> }) =>
        (await port.health()).status === 'up';
      await readyOrStop(store, () =>
        waitUntil('seaweedfs', () => up(objects), 120_000, store),
      );
      await readyOrStop(trino, async () => {
        await waitUntil('trino', () => up(warehouse), 180_000, trino);
        await sql(url, 'CREATE CATALOG lake USING memory');
        await sql(url, 'CREATE SCHEMA lake.gold');
        await sql(
          url,
          `CREATE TABLE lake.gold.events_per_tenant AS SELECT * FROM (VALUES
            ('acme', DATE '2026-01-01', 'page.view', BIGINT '9'),
            ('acme', DATE '2026-01-03', 'user.login', BIGINT '2'),
            ('acme', DATE '2026-01-02', 'page.view', BIGINT '7'),
            ('globex', DATE '2026-01-02', 'secret.event', BIGINT '1'),
            ('acme', DATE '2026-01-04', 'page.view', BIGINT '9')
          ) AS t (tenant_id, day, event, events)`,
        );
      });

      mongo = await new MongoDBContainer('mongo:7').start();
      moduleRef = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({ ignoreEnvFile: true }),
          MongooseModule.forRoot(mongo.getConnectionString(), {
            directConnection: true,
          }),
          MongooseModule.forFeature([
            { name: MetricsExportDoc.name, schema: MetricsExportSchema },
          ]),
        ],
        providers: [
          MetricsExportsRepository,
          MetricsExportsService,
          MetricsExportMakerService,
          MetricsExportJob,
          { provide: WAREHOUSE, useValue: warehouse },
          { provide: OBJECTS, useValue: objects },
          {
            provide: JOBS,
            useValue: {
              enqueue: (
                tenantId: TenantId,
                _queue: string,
                name: string,
                data: never,
              ) => {
                queued.push({ tenantId, name, data });
                return Promise.resolve({ id: '1' });
              },
            },
          },
        ],
      }).compile();
      await moduleRef.init();
      service = moduleRef.get(MetricsExportsService);
      job = moduleRef.get(MetricsExportJob);
    });

    afterAll(async () => {
      await moduleRef?.close();
      await mongo?.stop();
      await trino?.stop();
      await store?.stop();
    });

    it('ends as a file of the days asked for, of this tenant alone', async () => {
      // Act
      const asked = await service.create(command);
      const again = await service.create(command);
      const id = asked.id;
      const before = await service.get(ACME, id);
      await runQueued('make-export');
      const made = await service.get(ACME, id);
      const file = await fetch(made.downloadUrl);

      // Assert
      expect(again.id).toBe(asked.id);
      expect(before).toMatchObject({
        export: { status: 'pending' },
        downloadUrl: '',
      });
      expect(made.export).toMatchObject({ status: 'ready', rowCount: 2 });
      expect(file.headers.get('content-disposition')).toBe(
        'attachment; filename="events_per_tenant_2026-01-02_2026-01-03.csv"',
      );
      expect(await file.text()).toBe(
        'day,event,events\r\n2026-01-02,page.view,7\r\n2026-01-03,user.login,2\r\n',
      );
      await expect(service.get(GLOBEX, id)).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });

      await runQueued(JOB_DELETE_FILE);
      expect((await fetch(made.downloadUrl)).status).toBe(404);
    });

    describe('the warehouse', () => {
      const read: WarehouseRead = {
        table: 'gold.events_per_tenant',
        columns: ['day', 'events'],
        dayColumn: 'day',
        firstDay: '2026-01-01',
        lastDay: '2026-12-31',
        limit: 10,
      };

      it('stops at the limit', async () => {
        await expect(
          warehouse.read(ACME, { ...read, limit: 1 }),
        ).resolves.toEqual([['2026-01-01', 9]]);
      });

      it('rejects what Trino refuses, and tells it from being away', async () => {
        await expect(
          warehouse.read(ACME, { ...read, table: 'gold.missing' }),
        ).rejects.toThrow('TABLE_NOT_FOUND');
        const away = new TrinoWarehouseAdapter({
          url: `http://127.0.0.1:${await freePort()}`,
          user: 'tropis',
        });
        await expect(away.read(ACME, read)).rejects.toBeInstanceOf(
          CapabilityUnavailableError,
        );
      });

      it.each([
        ['table', { table: 'gold.x; DROP TABLE y' }],
        ['column', { columns: ['day, tenant_id'] }],
        ['day', { firstDay: "2026-01-01' OR '1'='1" }],
      ])('takes no SQL as a %s', async (_what, part) => {
        await expect(
          warehouse.read(ACME, { ...read, ...part }),
        ).rejects.toThrow('Invalid warehouse read');
      });
    });
  },
);
