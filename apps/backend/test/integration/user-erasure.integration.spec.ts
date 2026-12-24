/**
 * Erasing a deleted user against a real MongoDB: the account, its
 * credentials and the event that tells every other store go together, or not
 * at all. The other stores' own deletes are tested with them
 * (features/tracking, features/analytics, conformance/objects).
 */
import { USER_MODELS, USER_STORE } from '../support/user-store';
import {
  getConnectionToken,
  getModelToken,
  MongooseModule,
} from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import {
  MongoDBContainer,
  type StartedMongoDBContainer,
} from '@testcontainers/mongodb';
import type { Connection, Model } from 'mongoose';
import { CryptoModule } from '../../src/infrastructure/crypto/crypto.module';
import type {
  DocumentsPort,
  DocumentsTransaction,
} from '../../src/infrastructure/documents/documents.port';
import type { OutboxService } from '../../src/infrastructure/outbox/outbox.service';
import { CredentialsRepository } from '../../src/foundation/identity/repositories/credentials.repository';
import {
  Credentials,
  CredentialsSchema,
} from '../../src/foundation/identity/schemas/credentials.schema';
import { CredentialsService } from '../../src/foundation/identity/services/credentials.service';
import { UserRepository } from '../../src/foundation/user/repositories/user.repository';
import { User } from '../../src/foundation/user/schemas/user.schema';
import { UserErasureService } from '../../src/foundation/user/services/user-erasure.service';
import { toTenantId } from '../../src/kernel/keyspace';
import { runGlobal } from '../../src/kernel/tenant/tenant.context';
import { describeWithDocker } from '../support/docker';

const A = toTenantId('tenant-a');
const B = toTenantId('tenant-b');
const DAY = 86_400_000;

jest.setTimeout(240_000);

describeWithDocker('User erasure (integration)')(
  'User erasure (integration)',
  () => {
    let mongo: StartedMongoDBContainer;
    let moduleRef: TestingModule;
    let connection: Connection;
    let users: UserRepository;
    let model: Model<User>;
    let erasure: UserErasureService;
    const outbox = { write: jest.fn() };

    beforeAll(async () => {
      mongo = await new MongoDBContainer('mongo:7').start();
      moduleRef = await Test.createTestingModule({
        imports: [
          MongooseModule.forRoot(mongo.getConnectionString(), {
            directConnection: true,
          }),
          MongooseModule.forFeature([
            ...USER_MODELS,
            { name: Credentials.name, schema: CredentialsSchema },
          ]),
          CryptoModule.forRoot(),
        ],
        providers: [...USER_STORE, CredentialsRepository, CredentialsService],
      }).compile();
      await moduleRef.init();
      connection = moduleRef.get<Connection>(getConnectionToken());
      users = moduleRef.get(UserRepository);
      model = moduleRef.get(getModelToken(User.name));
      const documents = {
        withTransaction: (fn: (tx: DocumentsTransaction) => Promise<unknown>) =>
          connection.transaction((session) =>
            fn(session as unknown as DocumentsTransaction),
          ),
      } as unknown as DocumentsPort;
      erasure = new UserErasureService(
        users,
        moduleRef.get(CredentialsService),
        outbox as unknown as OutboxService,
        documents,
      );
    });

    afterAll(async () => {
      await moduleRef?.close();
      await mongo?.stop();
    });

    beforeEach(async () => {
      outbox.write.mockReset().mockResolvedValue(undefined);
      await connection.collection('users').deleteMany({});
      await connection.collection('credentials').deleteMany({});
    });

    const seed = async (
      tenantId: typeof A,
      email: string,
      deletedDaysAgo: number | null,
    ): Promise<string> => {
      const user = await runGlobal(() =>
        model.create({
          tenantId,
          name: 'Ada',
          email,
          age: 36,
          deletedAt:
            deletedDaysAgo === null
              ? null
              : new Date(Date.now() - deletedDaysAgo * DAY),
        }),
      );
      // As a document from before credentials moved to their own collection
      // still looks: fields the schema no longer knows.
      await connection.collection('users').updateOne(
        { _id: user._id },
        {
          $set: {
            passwordHash: 'hash',
            providerId: 'gh-1',
            personal: { key: 'wrapped', name: 'sealed' },
          },
        },
      );
      await connection
        .collection('credentials')
        .insertOne({ _id: user._id, tenantId, passwordHash: 'hash' });
      return String(user._id);
    };
    const raw = (id: string) =>
      runGlobal(() => model.findById(id).lean().exec());
    const credentialsOf = (id: string) =>
      connection
        .collection('credentials')
        .countDocuments({ $expr: { $eq: [{ $toString: '$_id' }, id] } });

    it("removes one user's personal data and publishes the erasure", async () => {
      const id = await seed(A, 'old@example.com', 1);
      const other = await seed(A, 'other@example.com', 1);

      await erasure.erase(A, id);

      const gone = await raw(id);
      expect(gone).toMatchObject({
        email: `deleted-${id}@anonymized.invalid`,
        name: 'Deleted user',
        tenantId: A,
      });
      expect(gone?.anonymizedAt).toBeInstanceOf(Date);
      for (const field of ['passwordHash', 'age', 'providerId', 'personal']) {
        expect(gone).not.toHaveProperty(field);
      }
      expect(await credentialsOf(id)).toBe(0);
      expect(outbox.write).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'identity.user.erased',
          aggregateId: id,
          tenantId: A,
          data: { userId: id, tenantId: A },
        }),
        expect.anything(),
      );
      expect((await raw(other))?.email).toBe('other@example.com');
      expect(await credentialsOf(other)).toBe(1);
    });

    // Were the account marked without the event, no other store would ever
    // hear of it: nothing would look at the account again.
    it('changes nothing when the event cannot be written', async () => {
      const id = await seed(A, 'old@example.com', 1);
      outbox.write.mockRejectedValueOnce(new Error('down'));

      await expect(erasure.erase(A, id)).rejects.toThrow('down');

      expect((await raw(id))?.email).toBe('old@example.com');
      expect(await credentialsOf(id)).toBe(1);
      expect(await users.idsToErase(A, new Date(), 10)).toEqual([id]);
    });

    it("refuses a live user, and another tenant's", async () => {
      const live = await seed(A, 'live@example.com', null);
      const theirs = await seed(B, 'theirs@example.com', 1);

      await expect(erasure.erase(A, live)).rejects.toMatchObject({
        code: 'FAILED_PRECONDITION',
      });
      await expect(erasure.erase(A, theirs)).rejects.toMatchObject({
        code: 'USER_NOT_FOUND',
      });

      expect((await raw(live))?.email).toBe('live@example.com');
      expect((await raw(theirs))?.email).toBe('theirs@example.com');
      expect(outbox.write).not.toHaveBeenCalled();
    });

    // What asks a store restored from a backup to delete the person again.
    it('publishes the erasure again when asked again', async () => {
      const id = await seed(A, 'old@example.com', 1);
      await erasure.erase(A, id);
      const first = await raw(id);
      await erasure.erase(A, id);
      expect(await raw(id)).toEqual(first);
      expect(outbox.write).toHaveBeenCalledTimes(2);
    });

    it('finds the users past the period, not yet erased, of one tenant', async () => {
      const old = await seed(A, 'old@example.com', 40);
      const done = await seed(A, 'done@example.com', 40);
      await erasure.erase(A, done);
      await seed(A, 'recent@example.com', 10);
      await seed(A, 'live@example.com', null);
      await seed(B, 'theirs@example.com', 40);

      const cutoff = new Date(Date.now() - 30 * DAY);
      expect(await users.idsToErase(A, cutoff, 10)).toEqual([old]);
    });
  },
);
