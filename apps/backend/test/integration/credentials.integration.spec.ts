/**
 * An account and its credentials against a real MongoDB: they are written
 * and deleted together, or not at all.
 */
import { MongooseModule } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import {
  MongoDBContainer,
  type StartedMongoDBContainer,
} from '@testcontainers/mongodb';
import { getConnectionToken } from '@nestjs/mongoose';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { Connection } from 'mongoose';
import { toTenantId } from '../../src/kernel/keyspace';
import type { TenantContext } from '../../src/kernel/tenant/tenant.context';
import type { CachePort } from '../../src/infrastructure/cache/cache.port';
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
import {
  CreateUserCommand,
  CreateUserHandler,
} from '../../src/foundation/user/commands/create-user.command';
import {
  DeleteUserCommand,
  DeleteUserHandler,
} from '../../src/foundation/user/commands/delete-user.command';
import { UserRepository } from '../../src/foundation/user/repositories/user.repository';
import {
  User,
  UserSchema,
} from '../../src/foundation/user/schemas/user.schema';
import { describeWithDocker } from '../support/docker';

const ACME = toTenantId('acme');
const GLOBEX = toTenantId('globex');

jest.setTimeout(240_000);

describeWithDocker('Credentials (integration)')(
  'Credentials (integration)',
  () => {
    let mongo: StartedMongoDBContainer;
    let moduleRef: TestingModule;
    let users: UserRepository;
    let credentials: CredentialsService;
    let create: CreateUserHandler;
    let remove: DeleteUserHandler;
    const outbox = { write: jest.fn() };

    beforeAll(async () => {
      mongo = await new MongoDBContainer('mongo:7').start();
      moduleRef = await Test.createTestingModule({
        imports: [
          MongooseModule.forRoot(mongo.getConnectionString(), {
            directConnection: true,
          }),
          MongooseModule.forFeature([
            { name: User.name, schema: UserSchema },
            { name: Credentials.name, schema: CredentialsSchema },
          ]),
          CryptoModule.forRoot(),
        ],
        providers: [UserRepository, CredentialsRepository, CredentialsService],
      }).compile();
      await moduleRef.init();
      users = moduleRef.get(UserRepository);
      credentials = moduleRef.get(CredentialsService);

      const connection = moduleRef.get<Connection>(getConnectionToken());
      const documents = {
        withTransaction: (fn: (tx: DocumentsTransaction) => Promise<unknown>) =>
          connection.transaction((session) =>
            fn(session as unknown as DocumentsTransaction),
          ),
      } as unknown as DocumentsPort;
      const tenant = { tenant: ACME } as TenantContext;
      create = new CreateUserHandler(
        users,
        outbox as unknown as OutboxService,
        { emit: jest.fn() } as unknown as EventEmitter2,
        documents,
        tenant,
        credentials,
      );
      remove = new DeleteUserHandler(
        users,
        outbox as unknown as OutboxService,
        { del: jest.fn() } as unknown as CachePort,
        documents,
        tenant,
        credentials,
      );
    });

    beforeEach(() => outbox.write.mockReset().mockResolvedValue(undefined));

    afterAll(async () => {
      await moduleRef?.close();
      await mongo?.stop();
    });

    const github = (email: string, providerId: string) =>
      create.execute(
        new CreateUserCommand('Ada', email, '', undefined, undefined, {
          provider: 'github',
          providerId,
        }),
      );

    it('keeps an account and its password together, in its own tenant', async () => {
      const { id } = await create.execute(
        new CreateUserCommand('Ada', 'ada@example.com', 'password-1'),
      );
      const verify = (tenant: typeof ACME) =>
        credentials.verifyPassword(tenant, id, 'password-1');
      await expect(verify(ACME)).resolves.toBe(true);
      await expect(verify(GLOBEX)).resolves.toBe(false);
    });

    it('writes neither when the transaction fails', async () => {
      outbox.write.mockRejectedValue(new Error('down'));
      await expect(github('half@example.com', 'gh-half')).rejects.toThrow();
      await expect(
        users.findByEmail(ACME, 'half@example.com'),
      ).resolves.toBeNull();
      await expect(
        credentials.findUserIdByProvider(ACME, 'github', 'gh-half'),
      ).resolves.toBeNull();
    });

    // Two concurrent first sign-ins with one provider account.
    it('creates one account per provider identity, leaving no second user', async () => {
      const results = await Promise.allSettled([
        github('one@example.com', 'gh-race'),
        github('two@example.com', 'gh-race'),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      const made = await Promise.all(
        ['one@example.com', 'two@example.com'].map((email) =>
          users.findByEmail(ACME, email),
        ),
      );
      expect(made.filter(Boolean)).toHaveLength(1);
    });

    it('ends sign-in with the account, and frees its provider identity', async () => {
      const { id } = await github('gone@example.com', 'gh-gone');
      await remove.execute(new DeleteUserCommand(id));
      await expect(
        credentials.findUserIdByProvider(ACME, 'github', 'gh-gone'),
      ).resolves.toBeNull();
      const again = await github('gone@example.com', 'gh-gone');
      await expect(
        credentials.findUserIdByProvider(ACME, 'github', 'gh-gone'),
      ).resolves.toBe(again.id);
    });
  },
);
