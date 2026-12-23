/**
 * UserRepository integration test — real MongoDB (mongo:7).
 * Covers CRUD, the unique (email, tenantId) compound index, soft delete,
 * and tenant scoping — the behavior unit tests with mocked models can't
 * honestly verify.
 */
import { Test, TestingModule } from '@nestjs/testing';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  MongoDBContainer,
  StartedMongoDBContainer,
} from '@testcontainers/mongodb';
import { UserRepository } from '../../src/foundation/user/repositories/user.repository';
import {
  User,
  UserSchema,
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

    beforeAll(async () => {
      mongo = await new MongoDBContainer('mongo:7').start();

      moduleRef = await Test.createTestingModule({
        imports: [
          MongooseModule.forRoot(mongo.getConnectionString(), {
            directConnection: true,
          }),
          MongooseModule.forFeature([{ name: User.name, schema: UserSchema }]),
        ],
        providers: [UserRepository],
      }).compile();

      await moduleRef.init();

      repo = moduleRef.get(UserRepository);
      model = moduleRef.get(getModelToken(User.name));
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
      expect((await repo.findAll(A, 1, 10)).total).toBe(0);

      // ... but the raw document survives for audit
      expect(await model.countDocuments({ _id: id, tenantId: A }).exec()).toBe(
        1,
      );

      // hard delete removes it entirely
      await repo.hardDelete(A, id);
      expect(await model.countDocuments({ _id: id, tenantId: A }).exec()).toBe(
        0,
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
      const pageA = await repo.findAll(A, 1, 10);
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

    // #24: the total was counted on every page.
    it('counts the total only when an offset page cannot tell it', async () => {
      const tenant = toTenantId('tenant-count');
      for (let i = 0; i < 5; i++) {
        await repo.create(tenant, { ...base, email: `count-${i}@example.com` });
      }
      const count = jest.spyOn(model, 'countDocuments');
      try {
        const full = await repo.findAll(tenant, 1, 2);
        expect(full).toMatchObject({ total: 5, totalPages: 3 });
        expect(count).toHaveBeenCalledTimes(1);

        count.mockClear();
        const last = await repo.findAll(tenant, 3, 2);
        expect(last.data).toHaveLength(1);
        expect(last).toMatchObject({ total: 5, totalPages: 3 });
        const single = await repo.findAll(tenant, 1, 10);
        expect(single.total).toBe(5);
        expect(count).not.toHaveBeenCalled();

        // Past the end: nothing on the page says how many there are.
        expect((await repo.findAll(tenant, 9, 2)).total).toBe(5);
        expect(count).toHaveBeenCalledTimes(1);
      } finally {
        count.mockRestore();
      }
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

    describe('anonymizeDeleted', () => {
      const DAY = 86_400_000;
      const now = Date.now();
      const daysAgo = (d: number) => new Date(now - d * DAY);
      const seed = (tenantId: string, email: string, deletedAt: Date | null) =>
        runGlobal(async () => {
          const user = await model.create({
            tenantId,
            name: 'Ada',
            email,
            age: 36,
            deletedAt,
          });
          // As a document from before credentials moved to their own
          // collection still looks: fields the schema no longer knows.
          await model.collection.updateOne(
            { _id: user._id },
            {
              $set: {
                passwordHash: 'hash',
                provider: 'github',
                providerId: 'gh-1',
              },
            },
          );
          return user;
        });
      const raw = (id: unknown) =>
        runGlobal(() => model.findById(id).lean().exec());

      // The retention rule: only this tenant's accounts deleted before the
      // cutoff lose their personal data, and nothing else changes.
      it('removes the personal data of accounts deleted before the cutoff, and only those', async () => {
        // Arrange
        const old = await seed(A, 'old@example.com', daysAgo(40));
        const recent = await seed(A, 'recent@example.com', daysAgo(10));
        const live = await seed(A, 'live@example.com', null);
        const otherTenant = await seed(B, 'other@example.com', daysAgo(40));

        // Act
        const changed = await repo.anonymizeDeleted(A, daysAgo(30), 10);

        // Assert
        expect(changed).toBe(1);
        const gone = await raw(old._id);
        expect(gone).toMatchObject({
          email: `deleted-${String(old._id)}@anonymized.invalid`,
          name: 'Deleted user',
          tenantId: A,
        });
        expect(gone?.anonymizedAt).toBeInstanceOf(Date);
        for (const field of ['passwordHash', 'age', 'provider', 'providerId']) {
          expect(gone).not.toHaveProperty(field);
        }
        for (const kept of [recent, live, otherTenant]) {
          const row = await raw(kept._id);
          expect(row?.email).toBe(kept.email);
          expect(row?.anonymizedAt ?? null).toBeNull();
        }
      });

      // A crash between the two must leave the account for the next run, not
      // mark it done with its credentials still there.
      it('leaves an account for the next run when erasing its other data fails', async () => {
        const old = await seed(A, 'old@example.com', daysAgo(40));
        await expect(
          repo.anonymizeDeleted(A, daysAgo(30), 10, () =>
            Promise.reject(new Error('down')),
          ),
        ).rejects.toThrow('down');
        expect((await raw(old._id))?.email).toBe('old@example.com');
        await expect(repo.anonymizeDeleted(A, daysAgo(30), 10)).resolves.toBe(
          1,
        );
      });

      it('changes nothing on a second run, and works through a backlog in batches', async () => {
        for (let i = 0; i < 5; i++) {
          await seed(A, `u${i}@example.com`, daysAgo(40));
        }
        expect(await repo.anonymizeDeleted(A, daysAgo(30), 2)).toBe(2);
        expect(await repo.anonymizeDeleted(A, daysAgo(30), 2)).toBe(2);
        expect(await repo.anonymizeDeleted(A, daysAgo(30), 2)).toBe(1);
        expect(await repo.anonymizeDeleted(A, daysAgo(30), 2)).toBe(0);
      });
    });
  },
);
