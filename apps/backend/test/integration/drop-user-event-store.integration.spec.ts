/**
 * The D-22 contract step against a real MongoDB: it drops the retired user
 * event store only once nothing has written it for the quiet period, and
 * only when confirmed.
 */
import mongoose from 'mongoose';
import {
  MongoDBContainer,
  StartedMongoDBContainer,
} from '@testcontainers/mongodb';
import {
  dropUserEventStore,
  USER_EVENT_STORE,
} from '../../scripts/lib/drop-user-event-store';
import { describeWithDocker } from '../support/docker';

jest.setTimeout(240_000);

describeWithDocker('drop-user-event-store (integration)')(
  'drop-user-event-store (integration)',
  () => {
    let container: StartedMongoDBContainer;
    let client: mongoose.mongo.MongoClient;
    let db: mongoose.mongo.Db;
    const now = new Date('2026-12-22T12:00:00Z');
    const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);
    const exists = () =>
      db.listCollections({ name: USER_EVENT_STORE }).hasNext();

    beforeAll(async () => {
      container = await new MongoDBContainer('mongo:7').start();
      client = await mongoose.mongo.MongoClient.connect(
        container.getConnectionString(),
        {
          directConnection: true,
        },
      );
      db = client.db('tropis');
    });

    afterAll(async () => {
      await client?.close();
      await container?.stop();
    });

    beforeEach(async () => {
      await db
        .collection(USER_EVENT_STORE)
        .drop()
        .catch(() => undefined);
    });

    it('does nothing when the store is already gone', async () => {
      await expect(
        dropUserEventStore(db, { confirm: true, now }),
      ).resolves.toEqual({ kind: 'absent' });
    });

    it('refuses while an older release may still write it', async () => {
      // Arrange
      await db
        .collection(USER_EVENT_STORE)
        .insertMany([
          { occurredAt: hoursAgo(30) },
          { occurredAt: hoursAgo(2) },
        ]);

      // Act
      const outcome = await dropUserEventStore(db, { confirm: true, now });

      // Assert
      expect(outcome).toEqual({ kind: 'still-written', newest: hoursAgo(2) });
      expect(await exists()).toBe(true);
    });

    it('only reports without --confirm, and drops with it', async () => {
      await db
        .collection(USER_EVENT_STORE)
        .insertMany([
          { occurredAt: hoursAgo(48) },
          { occurredAt: hoursAgo(30) },
        ]);

      await expect(
        dropUserEventStore(db, { confirm: false, now }),
      ).resolves.toMatchObject({ kind: 'dry-run', count: 2 });
      expect(await exists()).toBe(true);

      await expect(
        dropUserEventStore(db, { confirm: true, now }),
      ).resolves.toMatchObject({ kind: 'dropped', count: 2 });
      expect(await exists()).toBe(false);
    });
  },
);
