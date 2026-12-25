/**
 * The analytics feature against real stores: its stats and per-minute SQL
 * against ClickHouse built from the migrations, as the account the backend signs in
 * with (duplicates from at-least-once writers count once), and the event log
 * index that keeps CreateEvent idempotent, built by the Mongo migrations.
 */
import mongoose, { type Connection } from 'mongoose';
import {
  MongoDBContainer,
  type StartedMongoDBContainer,
} from '@testcontainers/mongodb';
import type { ClickHouseClient } from '@clickhouse/client';
import { toTenantId } from '../../../../src/kernel/keyspace';
import { ClickHouseOlapDriver } from '../../../../src/infrastructure/olap/adapters/clickhouse/clickhouse-olap.driver';
import { OlapClient } from '../../../../src/infrastructure/olap/olap.client';
import {
  assertIndexes,
  MissingIndexError,
} from '../../../../src/infrastructure/documents/indexes';
import { runMongoMigrations } from '../../../../src/infrastructure/migrations/adapters/mongo-migrations';
import { AnalyticsRepository } from '../../../../src/features/analytics/repositories/analytics.repository';
import {
  ERASE_STEP,
  EventLogRepository,
} from '../../../../src/features/analytics/repositories/event-log.repository';
import { WorkInProgressError } from '../../../../src/infrastructure/capability';
import { EVENT_LOG_REQUIRED_INDEXES } from '../../../../src/features/analytics/constants/analytics.indexes';
import {
  EventLog,
  EventLogSchema,
} from '../../../../src/features/analytics/schemas/event-log.schema';
import { describeWithDocker } from '../../../support/docker';
import { startMigratedClickHouse } from '../../../support/clickhouse';
import type { StartedContainer } from '../../../support/containers';

jest.setTimeout(240_000);

describeWithDocker('Analytics stores')('Analytics stores', () => {
  describe('ClickHouse reads', () => {
    let container: StartedContainer;
    let ch: ClickHouseClient;
    let repo: AnalyticsRepository;
    const acme = toTenantId('acme');
    const globex = toTenantId('globex');

    beforeAll(async () => {
      ({ container, ch } = await startMigratedClickHouse(
        'clickhouse-analytics',
      ));
      repo = new AnalyticsRepository(
        new OlapClient(new ClickHouseOlapDriver({} as never, ch)),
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

    it('lists events page by page, newest first, once each, past equal times', async () => {
      // Arrange: b and c share a millisecond, c was delivered twice
      const T = toTenantId('explorer');
      const now = Date.now();
      await repo.insertEvent(T, row('a', 'page_view', now - 3_000));
      await repo.insertEvent(T, row('b', 'page_view', now - 2_000));
      await repo.insertEvent(T, row('c', 'error', now - 2_000));
      await repo.insertEvent(T, row('c', 'error', now - 2_000));
      await repo.insertEvent(T, row('d', 'page_view', now - 1_000));
      await repo.insertEvent(T, row('old', 'page_view', now - 90_000));
      const from = now - 60_000;

      // Act
      const first = await repo.listEvents(T, {}, from, 2);
      const end = first[1];
      const rest = await repo.listEvents(T, {}, from, 10, {
        ts: end.timestamp,
        eventId: end.eventId,
      });
      const errors = await repo.listEvents(T, { eventType: 'error' }, from, 9);
      const nobody = await repo.listEvents(T, { userId: 'u2' }, from, 9);

      // Assert
      expect(first.map((e) => e.eventId)).toEqual(['d', 'c']);
      expect(rest.map((e) => e.eventId)).toEqual(['b', 'a']);
      expect(errors.map((e) => e.eventId)).toEqual(['c']);
      expect(nobody).toEqual([]);
    });

    // Reproduces the gap: nothing ever deleted these rows.
    it("erases a user's events and leaves the counts", async () => {
      const T = toTenantId('erasure');
      const now = Date.now();
      await repo.insertEvent(T, row('x1', 'page_view', now));
      await repo.insertEvent(T, {
        ...row('x2', 'page_view', now),
        user_id: 'u2',
      });

      await repo.eraseUser(T, 'u1');

      const result = await ch.query({
        query: `SELECT event_id FROM logs.analytics_events_v2 WHERE tenant_id = 'erasure'`,
        format: 'JSONEachRow',
      });
      expect(await result.json()).toEqual([{ event_id: 'x2' }]);
      const minutes = await repo.getMinutelyStats(60, T);
      expect(minutes.reduce((sum, m) => sum + m.count, 0)).toBe(2);
    });
  });

  describe('event log', () => {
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

    it("erases a user's events in one tenant only", async () => {
      const events = conn.db!.collection('eventlogs');
      await events.deleteMany({});
      const doc = { eventType: 'page_view', timestamp: 1 };
      await events.insertMany([
        { ...doc, tenantId: 'acme', userId: 'u1', eventId: 'a' },
        { ...doc, tenantId: 'acme', userId: 'u2', eventId: 'b' },
        { ...doc, tenantId: 'globex', userId: 'u1', eventId: 'c' },
      ]);
      const model = conn.model(EventLog.name, EventLogSchema);

      await new EventLogRepository(model).eraseUser(toTenantId('acme'), 'u1');

      const left = await events.find().sort({ eventId: 1 }).toArray();
      expect(left.map((e) => e.eventId)).toEqual(['b', 'c']);
    });

    // One delete over a big tenant's log outlived the socket at every retry.
    it('erases from a long log in steps that go on where the last call stopped', async () => {
      const events = conn.db!.collection('eventlogs');
      await events.deleteMany({});
      const count = 2 * ERASE_STEP + 10;
      await events.insertMany(
        Array.from({ length: count }, (_, i) => ({
          tenantId: 'acme',
          eventType: 'page_view',
          eventId: String(i),
          userId: i % 1000 === 0 ? 'u1' : 'u2',
          timestamp: i,
        })),
      );
      const repo = new EventLogRepository(
        conn.model(EventLog.name, EventLogSchema),
      );
      const erase = () => repo.eraseUser(toTenantId('acme'), 'u1', 0);
      const left = () => events.countDocuments({ userId: 'u1' });

      await expect(erase()).rejects.toBeInstanceOf(WorkInProgressError);
      expect(await left()).toBe(6);
      await expect(erase()).rejects.toBeInstanceOf(WorkInProgressError);
      expect(await left()).toBe(1);
      await erase();

      expect(await left()).toBe(0);
      expect(await events.countDocuments()).toBe(count - 11);
    });
  });
});
