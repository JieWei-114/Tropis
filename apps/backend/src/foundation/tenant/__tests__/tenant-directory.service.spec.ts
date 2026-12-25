import { toTenantId } from '../../../kernel/keyspace';
import type { CachePort } from '../../../infrastructure/cache/cache.port';
import type {
  DocumentsPort,
  DocumentsTransaction,
} from '../../../infrastructure/documents/documents.port';
import type { OutboxService } from '../../../infrastructure/outbox/outbox.service';
import type { TenantRepository } from '../repositories/tenant.repository';
import { TenantDirectoryService } from '../services/tenant-directory.service';
import { TENANT_RECORD_CACHE } from '../constants/tenant.constants';

describe('TenantDirectoryService', () => {
  const ACME = toTenantId('acme');
  let repo: Record<'findById' | 'listIds' | 'insert' | 'update', jest.Mock>;
  let cache: { getOrLoad: jest.Mock; del: jest.Mock };
  let outbox: { write: jest.Mock };
  let directory: TenantDirectoryService;
  const TX = {} as DocumentsTransaction;

  beforeEach(() => {
    repo = {
      findById: jest.fn().mockResolvedValue(null),
      listIds: jest.fn().mockResolvedValue([]),
      insert: jest.fn((t: Record<string, unknown>) => Promise.resolve(t)),
      update: jest.fn().mockResolvedValue(null),
    };
    cache = {
      getOrLoad: jest.fn((_k: unknown, _t: number, load: () => unknown) =>
        load(),
      ),
      del: jest.fn().mockResolvedValue(undefined),
    };
    outbox = { write: jest.fn().mockResolvedValue(undefined) };
    directory = new TenantDirectoryService(
      repo as unknown as TenantRepository,
      cache as unknown as CachePort,
      {
        withTransaction: (work: (tx: DocumentsTransaction) => unknown) =>
          work(TX),
      } as unknown as DocumentsPort,
      outbox as unknown as OutboxService,
    );
  });

  // Jobs that run once per tenant must see every tenant, fresh (no cache).
  it('lists every registered tenant from the store, bypassing the cache', async () => {
    repo.listIds.mockResolvedValue(['acme', 'globex']);
    await expect(directory.listIds()).resolves.toEqual(['acme', 'globex']);
    expect(cache.getOrLoad).not.toHaveBeenCalled();
  });

  it('maps a tenant through the cache, null when unregistered', async () => {
    await expect(directory.find(ACME)).resolves.toBeNull();
    expect(cache.getOrLoad).toHaveBeenCalledWith(
      TENANT_RECORD_CACHE.forTenant(ACME),
      60,
      expect.any(Function),
    );

    const record = { name: 'Acme', status: 'active', selfSignup: true };
    repo.findById.mockResolvedValue({ _id: 'acme', ...record });
    await expect(directory.find(ACME)).resolves.toEqual({
      id: ACME,
      ...record,
      region: '',
    });
  });

  // Someone may have tried to sign in before the tenant existed, which
  // caches "not registered" for a minute.
  it('creates a tenant and drops the cached miss', async () => {
    await expect(
      directory.create({ id: ACME, name: 'Acme', region: 'eu-west-1' }),
    ).resolves.toEqual({
      id: ACME,
      name: 'Acme',
      status: 'active',
      selfSignup: false,
      region: 'eu-west-1',
    });
    expect(cache.del).toHaveBeenCalledWith(TENANT_RECORD_CACHE.forTenant(ACME));
  });

  it('refuses a malformed id', async () => {
    await expect(
      directory.create({ id: 'bad tenant' as never, name: 'x' }),
    ).rejects.toMatchObject({ code: 'TENANT_INVALID' });
  });

  it('refuses to create over an existing tenant', async () => {
    repo.insert.mockResolvedValue(null);
    await expect(
      directory.create({ id: ACME, name: 'Mine now' }),
    ).rejects.toMatchObject({ code: 'TENANT_ALREADY_EXISTS' });
  });

  it('writes only the fields given and drops the cached record', async () => {
    repo.findById.mockResolvedValue({ _id: 'acme', status: 'active' });
    repo.update.mockResolvedValue({
      _id: 'acme',
      name: 'Acme',
      status: 'suspended',
    });
    await expect(
      directory.update(ACME, { status: 'suspended' }),
    ).resolves.toMatchObject({ status: 'suspended', selfSignup: false });
    expect(repo.update).toHaveBeenCalledWith(ACME, { status: 'suspended' }, TX);
    expect(cache.del).toHaveBeenCalledWith(TENANT_RECORD_CACHE.forTenant(ACME));
  });

  it('says a tenant to update is not there', async () => {
    await expect(directory.update(ACME, { name: 'x' })).rejects.toMatchObject({
      code: 'TENANT_NOT_FOUND',
    });
    expect(cache.del).not.toHaveBeenCalled();
  });

  // The write is done; failing it now would have the operator repeat it.
  it('keeps an update when the cache cannot be reached', async () => {
    repo.findById.mockResolvedValue({ _id: 'acme', status: 'active' });
    repo.update.mockResolvedValue({ _id: 'acme', name: 'B', status: 'active' });
    cache.del.mockRejectedValue(new Error('redis down'));
    await expect(directory.update(ACME, { name: 'B' })).resolves.toMatchObject({
      name: 'B',
    });
  });

  // Consumers end the tenant's streams and sockets on it, so it must be in the
  // same transaction, and must not come again with every later change.
  it.each([
    ['active', 'suspended', 1],
    ['suspended', 'suspended', 0],
    ['suspended', 'active', 0],
    ['active', 'active', 0],
  ])('from %s to %s publishes %i suspensions', async (from, to, times) => {
    repo.findById.mockResolvedValue({ _id: 'acme', status: from });
    repo.update.mockResolvedValue({ _id: 'acme', name: 'Acme', status: to });

    await directory.update(ACME, { name: 'Acme' });

    expect(outbox.write).toHaveBeenCalledTimes(times);
    if (times) {
      expect(outbox.write).toHaveBeenCalledWith(
        expect.objectContaining({
          topic: 'tenant-events',
          type: 'tenancy.tenant.suspended',
          tenantId: ACME,
          data: { tenantId: ACME },
        }),
        TX,
      );
    }
  });
});
