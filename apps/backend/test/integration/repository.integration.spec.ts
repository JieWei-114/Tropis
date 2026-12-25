/**
 * UserRepository integration test — real MongoDB (mongo:7).
 * Covers CRUD, the unique (email, tenantId) compound index, soft delete,
 * and tenant scoping — the behavior unit tests with mocked models can't
 * honestly verify.
 */
import { USER_DATA_KEY, USER_MODELS, USER_STORE } from '../support/user-store';
import { LocalDataKeys } from '../../src/infrastructure/crypto/adapters/local/local-data-keys.adapter';
import { resealUsers } from '../../src/foundation/user/migrations/reseal-users';
import { UserLookupKeysRepository } from '../../src/foundation/user/repositories/user-lookup-keys.repository';
import { PersonalDataCipher } from '../../src/foundation/user/repositories/personal-data.cipher';
import { Test, TestingModule } from '@nestjs/testing';
import {
  MongooseModule,
  getConnectionToken,
  getModelToken,
} from '@nestjs/mongoose';
import type { Connection, Model } from 'mongoose';
import {
  MongoDBContainer,
  StartedMongoDBContainer,
} from '@testcontainers/mongodb';
import { UserRepository } from '../../src/foundation/user/repositories/user.repository';
import {
  User,
  UserRole,
  UserStatus,
} from '../../src/foundation/user/schemas/user.schema';
import { describeWithDocker } from '../support/docker';
import { toTenantId } from '../../src/kernel/keyspace';
import { runGlobal } from '../../src/kernel/tenant/tenant.context';

const A = toTenantId('tenant-a');
const B = toTenantId('tenant-b');

jest.setTimeout(240_000);

describeWithDocker('UserRepository (integration)')(
  'UserRepository (integration)',
  () => {
    let mongo: StartedMongoDBContainer;
    let moduleRef: TestingModule;
    let repo: UserRepository;
    let model: Model<User>;
    let connection: Connection;

    beforeAll(async () => {
      mongo = await new MongoDBContainer('mongo:7').start();

      moduleRef = await Test.createTestingModule({
        imports: [
          MongooseModule.forRoot(mongo.getConnectionString(), {
            directConnection: true,
          }),
          MongooseModule.forFeature([...USER_MODELS]),
        ],
        providers: [...USER_STORE],
      }).compile();

      await moduleRef.init();

      repo = moduleRef.get(UserRepository);
      model = moduleRef.get(getModelToken(User.name));
      connection = moduleRef.get<Connection>(getConnectionToken());
      // Ensure the unique compound index actually exists before testing it
      await runGlobal(() => model.syncIndexes());
    });

    afterAll(async () => {
      await moduleRef?.close();
      await mongo?.stop();
    });

    beforeEach(async () => {
      await runGlobal(() => model.deleteMany({}).exec());
    });

    const base = { name: 'Bob', email: 'bob@example.com' };

    it('creates and finds a user (defaults applied)', async () => {
      const created = await repo.create(A, base);
      expect(created.tenantId).toBe('tenant-a');
      expect(created.status).toBe(UserStatus.ACTIVE);
      expect(created.deletedAt).toBeNull();

      const byId = await repo.findById(A, created._id.toString());
      expect(byId!.email).toBe('bob@example.com');

      const byEmail = await repo.findByEmail(A, 'bob@example.com');
      expect(byEmail!._id.toString()).toBe(created._id.toString());
    });

    it('updates a user', async () => {
      const created = await repo.create(A, base);
      const updated = await repo.update(A, created._id.toString(), {
        name: 'Bobby',
        age: 30,
      });
      expect(updated!.name).toBe('Bobby');
      expect(updated!.age).toBe(30);
    });

    it('soft deletes: hidden from queries but still in the collection', async () => {
      const created = await repo.create(A, base);
      const id = created._id.toString();

      const deleted = await repo.delete(A, id);
      expect(deleted!.deletedAt).toBeInstanceOf(Date);

      // filtered out of all normal reads
      expect(await repo.findById(A, id)).toBeNull();
      expect(await repo.findByEmail(A, base.email)).toBeNull();
      expect((await repo.findPage(A, 10)).total).toBe(0);

      // ... but the raw document survives for audit
      expect(await model.countDocuments({ _id: id, tenantId: A }).exec()).toBe(
        1,
      );
    });

    it('enforces email uniqueness per tenant', async () => {
      await repo.create(A, base);
      await expect(
        repo.create(A, { ...base, name: 'Imposter' }),
      ).rejects.toThrow(/E11000|duplicate key/i);
      // same email in a different tenant is fine
      await expect(repo.create(B, base)).resolves.toBeDefined();
    });

    // Two role changes in one millisecond: the second finds nothing to modify,
    // and must not conclude that no other admin is left.
    it('counts the other admins that are there, not the ones it changed', async () => {
      const [one, two] = await Promise.all(
        ['one', 'two'].map((n) =>
          repo.create(A, {
            name: n,
            email: `${n}@example.com`,
            roles: [UserRole.ADMIN],
          }),
        ),
      );
      jest.useFakeTimers({
        now: Date.now(),
        doNotFake: [
          'nextTick',
          'setImmediate',
          'setTimeout',
          'clearTimeout',
          'setInterval',
          'clearInterval',
          'queueMicrotask',
          'performance',
          'hrtime',
        ],
      });
      try {
        await repo.touchOtherAdmins(A, one._id.toString());
        expect(await repo.touchOtherAdmins(A, one._id.toString())).toBe(1);
      } finally {
        jest.useRealTimers();
      }
      expect(two.tenantId).toBe(A);
    });

    it('scopes every query to the tenant', async () => {
      const a = await repo.create(A, base);
      await repo.create(B, {
        name: 'Carol',
        email: 'carol@example.com',
      });

      // cross-tenant reads see nothing
      expect(await repo.findById(B, a._id.toString())).toBeNull();
      expect(await repo.findByEmail(B, base.email)).toBeNull();

      // list is scoped
      const pageA = await repo.findPage(A, 10);
      expect(pageA.total).toBe(1);
      expect(pageA.data[0].email).toBe(base.email);

      // cross-tenant update / delete are no-ops
      expect(
        await repo.update(B, a._id.toString(), { name: 'Hacked' }),
      ).toBeNull();
      expect(await repo.delete(B, a._id.toString())).toBeNull();
      await repo.incrementLoginCount(B, a._id.toString());
      const stillA = await repo.findById(A, a._id.toString());
      expect(stillA!.name).toBe('Bob');
      expect(stillA!.loginCount).toBe(0);
    });

    it('rejects any query or insert that names no tenant (schema fence)', async () => {
      await repo.create(A, base);
      await expect(model.find({ email: base.email }).exec()).rejects.toThrow(
        /tenant/i,
      );
      await expect(
        model.updateOne({ email: base.email }, { name: 'x' }).exec(),
      ).rejects.toThrow(/tenant/i);
      await expect(
        model.aggregate([{ $match: { email: base.email } }]).exec(),
      ).rejects.toThrow(/tenant/i);
      await expect(
        model.create({ name: 'N', email: 'n@example.com' }),
      ).rejects.toThrow(/tenant/i);
      await expect(
        model.updateOne({ tenantId: A }, { tenantId: B }).exec(),
      ).rejects.toThrow(/cannot be changed/);
      await expect(
        runGlobal(() => model.countDocuments({}).exec()),
      ).resolves.toBe(1);
    });

    it('pages by keyset, newest first, stable and without overlap, counting only full pages', async () => {
      const tenant = toTenantId('tenant-page');
      for (let i = 0; i < 5; i++) {
        await repo.create(tenant, {
          ...base,
          email: `page-${i}@example.com`,
          name: `Page ${i}`,
        });
      }
      const count = jest.spyOn(model, 'countDocuments');

      try {
        const first = await repo.findPage(tenant, 2);
        expect(first.data).toHaveLength(2);
        expect(first.total).toBe(5);
        expect(first.next).toMatchObject({ served: 2 });

        // A row inserted after the first page must not shift the next ones.
        await repo.create(tenant, { ...base, email: 'late@example.com' });

        const second = await repo.findPage(tenant, 2, first.next!);
        expect(second.data).toHaveLength(2);
        expect(second.next).toMatchObject({ served: 4 });

        count.mockClear();
        const third = await repo.findPage(tenant, 2, second.next!);
        expect(third.data).toHaveLength(1);
        expect(third.next).toBeNull();
        expect(third.total).toBe(5);
        expect(count).not.toHaveBeenCalled();

        // No document may appear on two pages, all five are seen once, newest first.
        const seen = [...first.data, ...second.data, ...third.data].map((d) =>
          d._id.toString(),
        );
        expect(new Set(seen).size).toBe(5);
        expect(seen).toEqual([...seen].sort().reverse());
      } finally {
        count.mockRestore();
      }

      // Keyset pages are tenant-scoped like every other read.
      expect(
        (await repo.findPage(toTenantId('tenant-other'), 10)).data,
      ).toHaveLength(0);
    });

    describe('personal data', () => {
      const ada = { name: 'Ada Lovelace', email: 'Ada@Example.com', age: 36 };
      const stored = (id: unknown) =>
        runGlobal(() =>
          model
            .findById(id as string)
            .lean()
            .exec(),
        );

      it('is not readable in MongoDB, and reads back as it was given', async () => {
        const { _id } = await repo.create(A, ada);
        const id = _id.toString();
        await repo.update(A, id, {
          name: 'Ada King',
          email: 'ada@new.example',
        });

        const kept = JSON.stringify(await stored(_id));
        for (const text of ['Ada Lovelace', 'Ada King', 'example']) {
          expect(kept).not.toContain(text);
        }
        expect(await stored(_id)).not.toHaveProperty('age');
        const plain = { name: 'Ada King', email: 'ada@new.example', age: 36 };
        expect(await repo.findById(A, id)).toMatchObject(plain);
        expect(await repo.findByEmail(A, 'ADA@new.example')).toMatchObject(
          plain,
        );
        expect(await repo.findByEmail(A, 'ada@example.com')).toBeNull();
        expect((await repo.findPage(A, 10)).data[0]).toMatchObject(plain);
        expect((await repo.delete(A, id))!.email).toBe('ada@new.example');
      });

      it('gives one address another fingerprint in every tenant', async () => {
        const a = await repo.create(A, ada);
        const b = await repo.create(B, ada);
        expect((await stored(a._id))!.email).not.toBe(
          (await stored(b._id))!.email,
        );
      });

      it('opens with the key of its own record only', async () => {
        const a = await repo.create(A, ada);
        const b = await repo.create(A, { ...ada, email: 'b@example.com' });
        const { personal } = (await stored(a._id))!;
        await runGlobal(() =>
          model.updateOne({ _id: b._id }, { $set: { personal } }).exec(),
        );
        const fresh = storeWith(new LocalDataKeys(USER_DATA_KEY));
        await expect(fresh.findById(A, b._id.toString())).rejects.toMatchObject(
          { code: 'INTERNAL' },
        );
      });

      // Records from before the encryption keep working, and cannot be
      // signed up again.
      it('still reads and finds a plain record, and encrypts it on its first change', async () => {
        const { _id } = await runGlobal(() =>
          model.create({ ...ada, tenantId: A }),
        );
        const id = _id.toString();
        expect(await repo.findByEmail(A, 'ada@example.com')).toMatchObject({
          name: 'Ada Lovelace',
        });

        await repo.update(A, id, { age: 37 });

        expect(JSON.stringify(await stored(_id))).not.toContain('Ada Lovelace');
        expect(await repo.findByEmail(A, 'ada@example.com')).toMatchObject({
          name: 'Ada Lovelace',
          age: 37,
        });
      });

      // An older release running beside this one can still let it happen.
      it('names a plain record whose email somebody else has, and seals the others', async () => {
        await repo.create(A, ada);
        const [twin] = await runGlobal(() =>
          model.create([
            { ...ada, tenantId: A },
            { ...ada, email: 'c@example.com', tenantId: A },
          ]),
        );
        await expect(
          resealUsers(
            connection.db!,
            personalWith(new LocalDataKeys(USER_DATA_KEY)),
          ),
        ).resolves.toEqual({
          plain: 1,
          rewrapped: 0,
          lookupKeys: 0,
          taken: [twin._id.toString()],
        });
      });

      it('is brought to a new master key, so the old one can go', async () => {
        const plain = await runGlobal(() =>
          model.create({ ...ada, tenantId: A }),
        );
        const sealed = await repo.create(A, { ...ada, email: 'b@example.com' });
        // Every user of B is encrypted, so nothing here looks up an email of B.
        await repo.create(B, ada);
        const NEW_KEY = 'BAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ';

        const tenants = await connection
          .collection('user_lookup_keys')
          .countDocuments();

        const both = new LocalDataKeys(NEW_KEY, USER_DATA_KEY);
        await expect(
          resealUsers(connection.db!, personalWith(both)),
        ).resolves.toEqual({
          plain: 1,
          rewrapped: 2,
          lookupKeys: tenants,
          taken: [],
        });
        await expect(
          resealUsers(connection.db!, personalWith(both)),
        ).resolves.toEqual({
          plain: 0,
          rewrapped: 0,
          lookupKeys: 0,
          taken: [],
        });

        const onlyNew = storeWith(new LocalDataKeys(NEW_KEY));
        expect(await onlyNew.findByEmail(A, 'ada@example.com')).toMatchObject({
          name: 'Ada Lovelace',
          age: 36,
          _id: plain._id,
        });
        expect(await onlyNew.findById(A, sealed._id.toString())).toMatchObject({
          email: 'b@example.com',
        });
        expect(await onlyNew.findByEmail(B, 'ada@example.com')).toMatchObject({
          name: 'Ada Lovelace',
        });
      });

      const personalWith = (keys: LocalDataKeys) =>
        new PersonalDataCipher(keys, moduleRef.get(UserLookupKeysRepository));
      const storeWith = (keys: LocalDataKeys) =>
        new UserRepository(model, personalWith(keys));
    });
  },
);
