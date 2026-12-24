/**
 * The Mongo migration runner (infrastructure/migrations) against a real
 * MongoDB: every step applies once and in order, a re-run changes nothing,
 * nothing is dropped, and the boot check fails until the migrations ran.
 */
import mongoose, { type Connection } from 'mongoose';
import {
  MongoDBContainer,
  StartedMongoDBContainer,
} from '@testcontainers/mongodb';
import {
  loadMigrations,
  migrationStatus,
  MIGRATIONS_COLLECTION,
  runMongoMigrations,
} from '../../src/infrastructure/migrations/adapters/mongo-migrations';
import { ensureIndex } from '../../src/infrastructure/migrations/mongo-step';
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
import {
  CREDENTIALS_COLLECTION,
  CREDENTIALS_PROVIDER_INDEX,
} from '../../src/foundation/identity/constants/credentials.indexes';
import { dropUserCredentialFields } from '../../src/foundation/identity/migrations/user-credentials';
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

    describe('credentials leaving users (0006, then the contract step)', () => {
      const seed = () =>
        db()
          .collection(USER_COLLECTION)
          .insertMany([
            {
              tenantId: 'acme',
              email: 'pw@x',
              passwordHash: 'h1',
              deletedAt: null,
            },
            {
              tenantId: 'acme',
              email: 'oauth@x',
              passwordHash: '',
              provider: 'github',
              providerId: 'gh-1',
              deletedAt: null,
            },
            {
              tenantId: 'acme',
              email: 'gone@x',
              passwordHash: 'h3',
              deletedAt: new Date(0),
            },
            { tenantId: 'acme', email: 'anonymized@x', deletedAt: new Date(0) },
          ]);
      const credentials = () =>
        db()
          .collection(CREDENTIALS_COLLECTION)
          .find()
          .sort({ _id: 1 })
          .toArray();
      const users = () => db().collection(USER_COLLECTION).find().toArray();

      it('copies every way to sign in, under the same id, and removes nothing', async () => {
        const { insertedIds: id } = await seed();
        const before = await users();
        await runMongoMigrations(db());

        expect(await credentials()).toEqual([
          { _id: id[0], tenantId: 'acme', passwordHash: 'h1', deletedAt: null },
          // No empty hash: this account has no password.
          {
            _id: id[1],
            tenantId: 'acme',
            provider: 'github',
            providerId: 'gh-1',
            deletedAt: null,
          },
          {
            _id: id[2],
            tenantId: 'acme',
            passwordHash: 'h3',
            deletedAt: new Date(0),
          },
        ]);
        expect(await users()).toEqual(before);
        expect(await indexNames(CREDENTIALS_COLLECTION)).toContain(
          CREDENTIALS_PROVIDER_INDEX.name,
        );
      });

      it('never puts an old hash back over a changed password', async () => {
        const { insertedIds: id } = await seed();
        await runMongoMigrations(db());
        await db()
          .collection(CREDENTIALS_COLLECTION)
          .updateOne({ _id: id[0] }, { $set: { passwordHash: 'changed' } });
        await db().collection(MIGRATIONS_COLLECTION).deleteMany({});
        await runMongoMigrations(db());
        expect((await credentials())[0].passwordHash).toBe('changed');
      });

      it('drops the old fields only when confirmed, copying late sign-ups first', async () => {
        await seed();
        await runMongoMigrations(db());
        await db().collection(USER_COLLECTION).insertOne({
          tenantId: 'acme',
          email: 'late@x',
          passwordHash: 'h5',
          deletedAt: null,
        });

        await expect(
          dropUserCredentialFields(db(), { confirm: false }),
        ).resolves.toEqual({ kind: 'dry-run', users: 4, uncopied: 1 });
        expect((await users()).filter((u) => 'passwordHash' in u)).toHaveLength(
          4,
        );

        await expect(
          dropUserCredentialFields(db(), { confirm: true }),
        ).resolves.toEqual({ kind: 'dropped', users: 4, uncopied: 1 });
        for (const user of await users()) {
          expect(user).not.toHaveProperty('passwordHash');
          expect(user).not.toHaveProperty('provider');
        }
        expect((await credentials()).map((c) => c.passwordHash)).toEqual([
          'h1',
          undefined,
          'h3',
          'h5',
        ]);
        await expect(
          dropUserCredentialFields(db(), { confirm: true }),
        ).resolves.toEqual({ kind: 'dropped', users: 0, uncopied: 0 });
      });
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
