import { captureLogs } from '../../../kernel/observability/__tests__/harness';
import { toTenantId } from '../../../kernel/keyspace';
import type { DocumentsPort } from '../../../infrastructure/documents/documents.port';
import type { RequestSignaturesPort } from '../../../infrastructure/crypto/request-signatures.port';
import { API_KEYS_PER_TENANT_MAX } from '../constants/api-key.constants';
import type { ApiKeyRepository } from '../repositories/api-key.repository';
import type { ApiKey } from '../schemas/api-key.schema';
import { ApiKeyService } from '../services/api-key.service';

const ACME = toTenantId('acme');
const NOW = new Date('2026-06-01T00:00:00Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const after = (ms: number) => new Date(NOW.getTime() + ms);

const OLD: ApiKey = {
  _id: 'ak_old',
  tenantId: 'acme',
  name: 'Partner',
  scopes: ['tracking:write'],
  sealedSecret: 'sealed-old',
  createdBy: 'admin-0',
  createdAt: after(-20 * DAY),
};

/** The rules of the service alone; api-keys.integration.spec.ts has the store. */
describe('ApiKeyService', () => {
  const tx = {};
  const repo = {
    countLive: jest.fn(),
    create: jest.fn(),
    findOwn: jest.fn(),
    replace: jest.fn(),
    revoke: jest.fn(),
    findAnyTenant: jest.fn(),
    setLastUsed: jest.fn(),
  };
  const service = new ApiKeyService(
    repo as unknown as ApiKeyRepository,
    {
      issueSecret: () =>
        Promise.resolve({ secret: 'plain', sealedSecret: 'sealed-new' }),
    } as unknown as RequestSignaturesPort,
    {
      withTransaction: (work: (t: unknown) => unknown) => work(tx),
    } as unknown as DocumentsPort,
  );

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    jest.resetAllMocks();
    repo.countLive.mockResolvedValue(0);
    repo.create.mockImplementation((tenantId: string, doc: object) =>
      Promise.resolve({ ...doc, tenantId }),
    );
    repo.replace.mockResolvedValue(true);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('stores the sealed secret and hands out the plain one, once', async () => {
    const { key, secret } = await service.create(
      ACME,
      {
        name: 'Partner',
        scopes: ['tracking:write', 'tracking:write'],
        expiresInDays: 30,
      },
      'admin-1',
    );
    expect(secret).toBe('plain');
    expect(key).toMatchObject({
      scopes: ['tracking:write'],
      status: 'active',
      createdBy: 'admin-1',
      expiresAt: after(30 * DAY),
    });
    expect(JSON.stringify(key)).not.toContain('sealed');
    const [, stored] = repo.create.mock.calls[0] as [string, ApiKey];
    expect(stored.sealedSecret).toBe('sealed-new');
    expect(JSON.stringify(stored)).not.toContain('plain');
  });

  it('refuses one key more than a tenant may hold', async () => {
    repo.countLive.mockResolvedValue(API_KEYS_PER_TENANT_MAX);
    await expect(
      service.create(
        ACME,
        { name: 'x', scopes: ['tracking:write'] },
        'admin-1',
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it.each([
    ['after the overlap', undefined, undefined, after(48 * HOUR)],
    [
      'at its own expiry when that is sooner',
      after(HOUR),
      after(20 * DAY + HOUR),
      after(HOUR),
    ],
  ])(
    'rotation ends the old key %s and gives the new one its lifetime and quota',
    async (_when, oldExpiry, newExpiry, oldEnds) => {
      repo.findOwn.mockResolvedValue({
        ...OLD,
        expiresAt: oldExpiry,
        requestsPerMinute: 50,
      });
      const { key } = await service.rotate(ACME, 'ak_old', 48, 'admin-1');
      expect(key).toMatchObject({
        name: OLD.name,
        scopes: OLD.scopes,
        requestsPerMinute: 50,
      });
      expect(key.expiresAt).toEqual(newExpiry);
      expect(repo.replace).toHaveBeenCalledWith(
        ACME,
        'ak_old',
        key.id,
        oldEnds,
        NOW,
        tx,
      );
    },
  );

  it('refuses a key the tenant does not have, or that can no longer be rotated', async () => {
    repo.findOwn.mockResolvedValueOnce(null);
    repo.revoke.mockResolvedValue(null);
    for (const attempt of [
      service.rotate(ACME, 'ak_none', 1, 'admin-1'),
      service.revoke(ACME, 'ak_none', 'admin-1'),
    ]) {
      await expect(attempt).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }

    repo.findOwn.mockResolvedValue(OLD);
    repo.replace.mockResolvedValue(false);
    await expect(
      service.rotate(ACME, 'ak_old', 1, 'admin-1'),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(repo.create).not.toHaveBeenCalled();
  });

  describe('recordUse', () => {
    const used = async (lastUsedAt?: Date) => {
      repo.findAnyTenant.mockResolvedValue({ ...OLD, lastUsedAt });
      await service.recordUse((await service.find('ak_old'))!);
    };

    it('writes at most once an hour, however busy the key is', async () => {
      await used(after(-HOUR + 1));
      expect(repo.setLastUsed).not.toHaveBeenCalled();
      await used(after(-HOUR));
      await used(undefined);
      expect(repo.setLastUsed.mock.calls).toEqual([
        [ACME, 'ak_old', NOW],
        [ACME, 'ak_old', NOW],
      ]);
    });

    it('lets the signed request go on when the write fails, and logs it', async () => {
      const { records } = captureLogs();
      repo.setLastUsed.mockRejectedValue(new Error('mongo down'));
      await expect(used()).resolves.toBeUndefined();
      expect(records).toContainEqual(
        expect.objectContaining({
          event: 'api-keys.last-use-not-recorded',
          'api_key.id': 'ak_old',
        }),
      );
    });
  });
});
