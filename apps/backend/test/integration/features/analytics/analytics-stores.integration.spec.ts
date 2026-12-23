/**
 * The analytics feature against real stores: its stats and per-minute SQL
 * against ClickHouse built from infra/clickhouse/init-analytics.sql
 * (duplicates from at-least-once writers count once), and the event log
 * index that keeps CreateEvent idempotent, built by the Mongo migrations.
 */
import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import { join } from 'path';
import mongoose, { type Connection } from 'mongoose';
import {
  MongoDBContainer,
  type StartedMongoDBContainer,
} from '@testcontainers/mongodb';
import { createClient, type ClickHouseClient } from '@clickhouse/client';
import { toTenantId } from '../../../../src/kernel/keyspace';
import { ClickHouseOlapEngine } from '../../../../src/infrastructure/olap/adapters/clickhouse/clickhouse-olap.engine';
import { OlapClient } from '../../../../src/infrastructure/olap/olap.client';
import {
  assertIndexes,
  MissingIndexError,
} from '../../../../src/infrastructure/documents/indexes';
import { runMongoMigrations } from '../../../../scripts/lib/mongo-migrations';
import { AnalyticsRepository } from '../../../../src/features/analytics/repositories/analytics.repository';
import { EVENT_LOG_REQUIRED_INDEXES } from '../../../../src/features/analytics/constants/analytics.indexes';
import {
  EventLog,
  EventLogSchema,
} from '../../../../src/features/analytics/schemas/event-log.schema';
import { describeWithDocker } from '../../../support/docker';
import {
  readyOrStop,
  startContainer,
  waitUntil,
  type StartedContainer,
} from '../../../support/containers';

jest.setTimeout(240_000);

const PASSWORD = 'analytics';
const INIT = join(
  __dirname,
  '../../../../../../infra/clickhouse/init-analytics.sql',
);

describeWithDocker('Analytics stores')('Analytics stores', () => {
  describe('ClickHouse reads', () => {
    let container: StartedContainer;
    let ch: ClickHouseClient;
    let repo: AnalyticsRepository;
    const acme = toTenantId('acme');
    const globex = toTenantId('globex');

    beforeAll(async () => {
      container = startContainer({
        image: 'clickhouse/clickhouse-server:24',
        label: 'clickhouse-analytics',
        ports: [8123],
        env: { CLICKHOUSE_PASSWORD: PASSWORD },
      });
      ch = createClient({
        url: `http://${container.host}:${container.port(8123)}`,
        username: 'default',
        password: PASSWORD,
      });
      await readyOrStop(container, () =>
        waitUntil(
          'clickhouse',
          async () => {
            await ch.command({ query: 'SELECT 1' });
            return true;
          },
          120_000,
          container,
        ),
      );
      execFileSync(
        'docker',
        [
          'exec',
          '-i',
          container.name,
          'clickhouse-client',
          '--password',
          PASSWORD,
          '--multiquery',
        ],
        { input: readFileSync(INIT) },
      );
      repo = new AnalyticsRepository(
        new OlapClient(new ClickHouseOlapEngine({} as never, ch)),
      );
    });

    afterAll(async () => {
      await ch?.close();
      await container?.stop();
    });

    const row = (eventId: string, eventType: string, ts: number) => ({
      event_id: eventId,
      event_type: eventType,
      user_id: 'u1',
      payload: '{}',
      ts,
    });

    it('counts each event once and reports the exact last-seen time', async () => {
      // Arrange: e2 written twice (a redelivery), another tenant alongside
      const now = Date.now();
      await repo.insertEvent(acme, row('e1', 'page_view', now - 120_000));
      await repo.insertEvent(acme, row('e2', 'page_view', now - 60_000));
      await repo.insertEvent(acme, row('e2', 'page_view', now - 60_000));
      await repo.insertEvent(acme, row('e3', 'button_click', now - 30_000));
      await repo.insertEvent(
        acme,
        row('old', 'page_view', now - 3 * 86_400_000),
      );
      await repo.insertEvent(globex, row('g1', 'page_view', now - 10_000));

      // Act
      const stats = await repo.getStatsByType(now - 86_400_000, acme);

      // Assert
      expect(stats).toEqual([
        { eventType: 'page_view', count: 2, lastSeen: now - 60_000 },
        { eventType: 'button_click', count: 1, lastSeen: now - 30_000 },
      ]);
    });

    it('counts distinct events per minute', async () => {
      const minutes = await repo.getMinutelyStats(60, acme);
      const total = minutes.reduce((sum, m) => sum + m.count, 0);
      expect(total).toBe(3);
    });
  });

  describe('event log indexes', () => {
    let mongo: StartedMongoDBContainer;
    let conn: Connection;

    beforeAll(async () => {
      mongo = await new MongoDBContainer('mongo:7').start();
      conn = await mongoose
        .createConnection(mongo.getConnectionString(), {
          directConnection: true,
          dbName: 'analytics',
          autoIndex: false,
        })
        .asPromise();
    });

    afterAll(async () => {
      await conn?.close();
      await mongo?.stop();
    });

    it('fails boot until the migration built the idempotency index, which then rejects a second event per key', async () => {
      // Arrange
      const model = conn.model(EventLog.name, EventLogSchema);
      await expect(
        assertIndexes(model, EVENT_LOG_REQUIRED_INDEXES),
      ).rejects.toBeInstanceOf(MissingIndexError);

      // Act
      await runMongoMigrations(conn.db!);

      // Assert
      await expect(
        assertIndexes(model, EVENT_LOG_REQUIRED_INDEXES),
      ).resolves.toBeUndefined();
      const doc = {
        tenantId: 'acme',
        eventType: 'page_view',
        userId: 'u1',
        timestamp: 1,
      };
      const events = conn.db!.collection('eventlogs');
      await events.insertOne({ ...doc, eventId: 'a', idempotencyKey: 'k1' });
      await events.insertOne({ ...doc, eventId: 'b' });
      await events.insertOne({ ...doc, eventId: 'c' });
      await events.insertOne({
        ...doc,
        tenantId: 'globex',
        eventId: 'd',
        idempotencyKey: 'k1',
      });
      await expect(
        events.insertOne({ ...doc, eventId: 'e', idempotencyKey: 'k1' }),
      ).rejects.toMatchObject({ code: 11000 });
    });
  });
});
