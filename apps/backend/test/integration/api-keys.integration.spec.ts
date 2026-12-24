/**
 * The partner API key registry against a real MongoDB: what a key's life
 * (issue, rotate, revoke) means for a signed request that names it.
 */
import { ConfigModule } from '@nestjs/config';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import {
  MongoDBContainer,
  type StartedMongoDBContainer,
} from '@testcontainers/mongodb';
import type { Connection } from 'mongoose';
import { apiKeyStatus } from '../../src/kernel/auth/api-key-directory.port';
import { toTenantId } from '../../src/kernel/keyspace';
import { LocalRequestSignatures } from '../../src/infrastructure/crypto/adapters/local/local-request-signatures.adapter';
import { REQUEST_SIGNATURES } from '../../src/infrastructure/crypto/request-signatures.port';
import {
  DOCUMENTS,
  type DocumentsTransaction,
} from '../../src/infrastructure/documents/documents.port';
import { API_KEYS_PER_TENANT_MAX } from '../../src/foundation/api-keys/constants/api-key.constants';
import { ApiKeyRepository } from '../../src/foundation/api-keys/repositories/api-key.repository';
import {
  ApiKey,
  ApiKeySchema,
} from '../../src/foundation/api-keys/schemas/api-key.schema';
import { ApiKeyService } from '../../src/foundation/api-keys/services/api-key.service';
import { describeWithDocker } from '../support/docker';

const ACME = toTenantId('acme');
const GLOBEX = toTenantId('globex');
const NEW_KEY = { name: 'Partner', scopes: ['tracking:write' as const] };

jest.setTimeout(240_000);

describeWithDocker('API keys (integration)')('API keys (integration)', () => {
  let mongo: StartedMongoDBContainer;
  let moduleRef: TestingModule;
  let service: ApiKeyService;
  let connection: Connection;

  beforeAll(async () => {
    mongo = await new MongoDBContainer('mongo:7').start();
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ ignoreEnvFile: true }),
        MongooseModule.forRoot(mongo.getConnectionString(), {
          directConnection: true,
        }),
        MongooseModule.forFeature([
          { name: ApiKey.name, schema: ApiKeySchema },
        ]),
      ],
      providers: [
        ApiKeyRepository,
        ApiKeyService,
        {
          provide: REQUEST_SIGNATURES,
          useValue: new LocalRequestSignatures(
            Buffer.alloc(32, 2).toString('base64url'),
          ),
        },
        {
          provide: DOCUMENTS,
          inject: [getConnectionToken()],
          useFactory: (c: Connection) => ({
            withTransaction: <T>(
              work: (tx: DocumentsTransaction) => Promise<T>,
            ) =>
              c.transaction((s) => work(s as unknown as DocumentsTransaction)),
          }),
        },
      ],
    }).compile();
    await moduleRef.init();
    service = moduleRef.get(ApiKeyService);
    connection = moduleRef.get(getConnectionToken());
  });

  afterAll(async () => {
    await moduleRef?.close();
    await mongo?.stop();
  });

  beforeEach(async () => {
    await connection.collection('api_keys').deleteMany({});
  });

  const status = async (id: string) => {
    const found = await service.find(id);
    return found && apiKeyStatus(found);
  };

  it('stores the secret sealed, and finds the key by its id alone', async () => {
    const { key, secret } = await service.create(ACME, NEW_KEY, 'admin-1');
    const stored = await connection.collection('api_keys').findOne({});
    expect(JSON.stringify(stored)).not.toContain(secret);
    expect(key).not.toHaveProperty('sealedSecret');
    await expect(service.find(key.id)).resolves.toMatchObject({
      id: key.id,
      tenantId: ACME,
      scopes: ['tracking:write'],
    });
    await expect(service.find('ak_none')).resolves.toBeNull();
  });

  it('keeps the keys of one tenant from the admins of another', async () => {
    const { key } = await service.create(ACME, NEW_KEY, 'admin-1');
    await expect(service.list(GLOBEX)).resolves.toEqual([]);
    for (const attempt of [
      service.revoke(GLOBEX, key.id, 'admin-2'),
      service.rotate(GLOBEX, key.id, 1, 'admin-2'),
    ]) {
      await expect(attempt).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
    await expect(status(key.id)).resolves.toBe('active');
  });

  it('revokes at once, keeps the first time, and never rotates back to life', async () => {
    const { key } = await service.create(ACME, NEW_KEY, 'admin-1');
    const first = await service.revoke(ACME, key.id, 'admin-1');
    const again = await service.revoke(ACME, key.id, 'admin-1');
    expect(again.revokedAt).toEqual(first.revokedAt);
    await expect(status(key.id)).resolves.toBe('revoked');
    await expect(
      service.rotate(ACME, key.id, 24, 'admin-1'),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    // The refused rotation left no successor behind.
    await expect(service.list(ACME)).resolves.toHaveLength(1);
  });

  it('rotates to a successor while the old key works for the overlap', async () => {
    const { key: old } = await service.create(
      ACME,
      { ...NEW_KEY, expiresInDays: 90 },
      'admin-1',
    );
    const { key: next } = await service.rotate(ACME, old.id, 24, 'admin-2');
    expect(next).toMatchObject({ ...NEW_KEY, createdBy: 'admin-2' });
    expect(next.expiresAt!.getTime() - next.createdAt.getTime()).toBe(
      90 * 24 * 3_600_000,
    );
    const ended = (await service.list(ACME)).find((k) => k.id === old.id)!;
    expect(ended.replacedBy).toBe(next.id);
    expect(ended.expiresAt!.getTime() - next.createdAt.getTime()).toBe(
      24 * 3_600_000,
    );
    await expect(status(old.id)).resolves.toBe('active');
  });

  it('stops the old key at once without an overlap', async () => {
    const { key } = await service.create(ACME, NEW_KEY, 'admin-1');
    await service.rotate(ACME, key.id, 0, 'admin-1');
    await expect(status(key.id)).resolves.toBe('expired');
  });

  it('lets one of two concurrent rotations win', async () => {
    const { key } = await service.create(ACME, NEW_KEY, 'admin-1');
    const results = await Promise.allSettled([
      service.rotate(ACME, key.id, 1, 'admin-1'),
      service.rotate(ACME, key.id, 1, 'admin-1'),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    await expect(service.list(ACME)).resolves.toHaveLength(2);
  });

  // Reproduces the gap: revoked keys counted, so a tenant that had issued 200
  // in its life could never make or rotate one again.
  it('holds a tenant to its live keys, and never hides one behind the ended', async () => {
    const { key: oldest } = await service.create(ACME, NEW_KEY, 'admin-1');
    const ended = Array.from(
      { length: API_KEYS_PER_TENANT_MAX + 5 },
      (_, i) => ({
        _id: `ak_ended_${i}`,
        tenantId: ACME,
        name: 'Old',
        scopes: ['tracking:write'],
        sealedSecret: 'x',
        createdBy: 'admin-1',
        createdAt: new Date(Date.now() + 60_000 + i),
        revokedAt: new Date(),
      }),
    );
    await connection
      .collection<(typeof ended)[number]>('api_keys')
      .insertMany(ended);

    await expect(
      service.create(ACME, NEW_KEY, 'admin-1'),
    ).resolves.toBeDefined();
    const listed = await service.list(ACME);
    expect(listed).toHaveLength(API_KEYS_PER_TENANT_MAX + 2);
    expect(listed.map((k) => k.id)).toContain(oldest.id);

    await connection
      .collection('api_keys')
      .updateMany({ name: 'Old' }, { $unset: { revokedAt: 1 } });
    await expect(
      service.create(ACME, NEW_KEY, 'admin-1'),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('notes the last use about once an hour', async () => {
    const { key } = await service.create(ACME, NEW_KEY, 'admin-1');
    await service.recordUse((await service.find(key.id))!);
    const used = (await service.find(key.id))!;
    expect(used.lastUsedAt).toBeInstanceOf(Date);
    await service.recordUse(used);
    expect((await service.find(key.id))!.lastUsedAt).toEqual(used.lastUsedAt);
  });
});
