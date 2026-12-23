/**
 * The Mongo migration runner (scripts/mongo-migrate.ts) against a real
 * MongoDB: every step applies once and in order, a re-run changes nothing,
 * nothing is dropped, and the boot check fails until the migrations ran.
 */
import mongoose, { type Connection } from 'mongoose';
import {
  MongoDBContainer,
  StartedMongoDBContainer,
} from '@testcontainers/mongodb';
import {
  ensureIndex,
  loadMigrations,
  migrationStatus,
  MIGRATIONS_COLLECTION,
  runMongoMigrations,
} from '../../scripts/lib/mongo-migrations';
import {
  assertIndexes,
  MissingIndexError,
} from '../../src/infrastructure/documents/indexes';
import {
  USER_COLLECTION,
  USER_INDEXES,
  USER_REQUIRED_INDEXES,
} from '../../src/foundation/user/constants/user.indexes';
import {
  OUTBOX_COLLECTION,
  OUTBOX_INDEXES,
} from '../../src/infrastructure/outbox/outbox.indexes';
import {
  Outbox,
  OutboxSchema,
} from '../../src/infrastructure/outbox/outbox.schema';
import {
  User,
  UserSchema,
} from '../../src/foundation/user/schemas/user.schema';
import { describeWithDocker } from '../support/docker';

jest.setTimeout(240_000);

describeWithDocker('Mongo migrations (integration)')(
  'Mongo migrations (integration)',
  () => {
    let mongo: StartedMongoDBContainer;
    let conn: Connection;
    let dbIndex = 0;

    beforeAll(async () => {
      mongo = await new MongoDBContainer('mongo:7').start();
    });

    afterAll(async () => {
      await mongo?.stop();
    });

    beforeEach(async () => {
      dbIndex += 1;
      conn = await mongoose
        .createConnection(mongo.getConnectionString(), {
          directConnection: true,
          dbName: `migrations_${dbIndex}`,
          autoIndex: false,
        })
        .asPromise();
    });

    afterEach(() => conn.close());

    const db = () => conn.db!;
    const indexNames = async (collection: string) =>
      (
        (await db().collection(collection).listIndexes().toArray()) as Array<{
          name?: string;
        }>
      ).map((i) => String(i.name));

    it('applies every step once, in order, and a re-run changes nothing', async () => {
      const migrations = loadMigrations();
      expect(migrations.map((m) => m.id)).toEqual(
        [...migrations.map((m) => m.id)].sort(),
      );

      const first = await runMongoMigrations(db(), migrations);
      expect(first).toEqual(migrations.map((m) => m.id));
      expect(await runMongoMigrations(db(), migrations)).toEqual([]);
      expect((await migrationStatus(db(), migrations)).pending).toEqual([]);
      expect(
        await db().collection(MIGRATIONS_COLLECTION).countDocuments(),
      ).toBe(migrations.length);

      expect(await indexNames(USER_COLLECTION)).toEqual(
        expect.arrayContaining(USER_INDEXES.map((s) => s.name)),
      );
      expect(await indexNames(OUTBOX_COLLECTION)).toEqual(
        expect.arrayContaining(OUTBOX_INDEXES.map((s) => s.name)),
      );
    });

    it('re-runs a step whose record is missing without harm (crash before the record)', async () => {
      const migrations = loadMigrations();
      await runMongoMigrations(db(), migrations);
      await db().collection(MIGRATIONS_COLLECTION).deleteMany({});
      await expect(runMongoMigrations(db(), migrations)).resolves.toEqual(
        migrations.map((m) => m.id),
      );
    });

    it('keeps indexes it does not know and an equivalent one under another name', async () => {
      const users = db().collection(USER_COLLECTION);
      await users.createIndex({ email: 1 }, { name: 'legacy_email' });
      await users.createIndex(
        { tenantId: 1, email: 1 },
        {
          name: 'built_by_hand',
          unique: true,
          partialFilterExpression: { deletedAt: null },
        },
      );
      await runMongoMigrations(db());
      const names = await indexNames(USER_COLLECTION);
      expect(names).toEqual(
        expect.arrayContaining(['legacy_email', 'built_by_hand']),
      );
      expect(names).not.toContain('tenantId_1_email_1');
    });

    it('refuses to make the provider identity unique over live duplicates', async () => {
      const row = {
        tenantId: 'acme',
        provider: 'google',
        providerId: 'g-1',
        deletedAt: null,
      };
      await db()
        .collection(USER_COLLECTION)
        .insertMany([
          { ...row, email: 'a@example.com' },
          { ...row, email: 'b@example.com' },
        ]);
      await expect(runMongoMigrations(db())).rejects.toThrow(
        /share a provider identity/,
      );
      expect(
        await db()
          .collection(MIGRATIONS_COLLECTION)
          .countDocuments({ _id: '0001-user-indexes' as never }),
      ).toBe(0);
    });

    it('stops on an index of the same name but another shape', async () => {
      await db()
        .collection(USER_COLLECTION)
        .createIndex({ tenantId: 1 }, { name: USER_INDEXES[0].name });
      await expect(
        ensureIndex(db(), USER_COLLECTION, USER_INDEXES[0]),
      ).rejects.toThrow(/another shape/);
    });

    it('fails the boot check until the migrations built the required indexes', async () => {
      const UserModel = conn.model(User.name, UserSchema);
      const OutboxModel = conn.model(Outbox.name, OutboxSchema);
      await expect(
        assertIndexes(UserModel, USER_REQUIRED_INDEXES),
      ).rejects.toBeInstanceOf(MissingIndexError);
      await expect(
        assertIndexes(OutboxModel, OUTBOX_INDEXES),
      ).rejects.toBeInstanceOf(MissingIndexError);

      await runMongoMigrations(db());
      await expect(
        assertIndexes(UserModel, USER_REQUIRED_INDEXES),
      ).resolves.toBeUndefined();
      await expect(
        assertIndexes(OutboxModel, OUTBOX_INDEXES),
      ).resolves.toBeUndefined();
    });
  },
);
