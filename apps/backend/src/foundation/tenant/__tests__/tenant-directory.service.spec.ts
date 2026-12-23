import { toTenantId } from '../../../kernel/keyspace';
import type { CachePort } from '../../../infrastructure/cache/cache.port';
import type { TenantRepository } from '../repositories/tenant.repository';
import { TenantDirectoryService } from '../services/tenant-directory.service';
import { TENANT_RECORD_CACHE } from '../constants/tenant.constants';

describe('TenantDirectoryService', () => {
  const ACME = toTenantId('acme');
  let repo: Record<
    'findById' | 'upsert' | 'listIds' | 'page' | 'insert' | 'update',
    jest.Mock
  >;
  let cache: { getOrLoad: jest.Mock; del: jest.Mock };
  let directory: TenantDirectoryService;

  beforeEach(() => {
    repo = {
      findById: jest.fn().mockResolvedValue(null),
      upsert: jest.fn((t: Record<string, unknown>) => Promise.resolve(t)),
      listIds: jest.fn().mockResolvedValue([]),
      page: jest.fn().mockResolvedValue([]),
      insert: jest.fn((t: Record<string, unknown>) => Promise.resolve(t)),
      update: jest.fn().mockResolvedValue(null),
    };
    cache = {
      getOrLoad: jest.fn((_k: unknown, _t: number, load: () => unknown) =>
        load(),
      ),
      del: jest.fn().mockResolvedValue(undefined),
    };
    directory = new TenantDirectoryService(
      repo as unknown as TenantRepository,
      cache as unknown as CachePort,
    );
  });

  // Jobs that run once per tenant must see every tenant, fresh (no cache).
  it('lists every registered tenant from the store, bypassing the cache', async () => {
    repo.listIds.mockResolvedValue(['acme', 'globex']);
    await expect(directory.listIds()).resolves.toEqual(['acme', 'globex']);
    expect(cache.getOrLoad).not.toHaveBeenCalled();
  });

  it('reports an unregistered tenant as null', async () => {
    await expect(directory.find(ACME)).resolves.toBeNull();
    expect(cache.getOrLoad).toHaveBeenCalledWith(
      TENANT_RECORD_CACHE.forTenant(ACME),
      60,
      expect.any(Function),
    );
  });

  it('maps a registered tenant', async () => {
    repo.findById.mockResolvedValue({
      _id: 'acme',
      name: 'Acme',
      status: 'active',
      selfSignup: true,
    });
    await expect(directory.find(ACME)).resolves.toEqual({
      id: ACME,
      name: 'Acme',
      status: 'active',
      selfSignup: true,
    });
  });

  it('registers closed to self sign-up by default and drops the cached record', async () => {
    await expect(
      directory.register({ id: ACME, name: 'Acme' }),
    ).resolves.toEqual({
      id: ACME,
      name: 'Acme',
      status: 'active',
      selfSignup: false,
    });
    expect(cache.del).toHaveBeenCalledWith(TENANT_RECORD_CACHE.forTenant(ACME));
  });

  it('rejects a malformed tenant id', async () => {
    await expect(
      directory.register({ id: 'bad tenant' as never, name: 'x' }),
    ).rejects.toMatchObject({ code: 'TENANT_INVALID' });
  });

  // Someone may have tried to sign in before the tenant existed, which
  // caches "not registered" for a minute.
  it('creates a tenant and drops the cached miss', async () => {
    await expect(directory.create({ id: ACME, name: 'Acme' })).resolves.toEqual(
      { id: ACME, name: 'Acme', status: 'active', selfSignup: false },
    );
    expect(cache.del).toHaveBeenCalledWith(TENANT_RECORD_CACHE.forTenant(ACME));
  });

  it('refuses to create over an existing tenant', async () => {
    repo.insert.mockResolvedValue(null);
    await expect(
      directory.create({ id: ACME, name: 'Mine now' }),
    ).rejects.toMatchObject({ code: 'TENANT_ALREADY_EXISTS' });
  });

  it('writes only the fields given and drops the cached record', async () => {
    repo.update.mockResolvedValue({
      _id: 'acme',
      name: 'Acme',
      status: 'suspended',
    });
    await expect(
      directory.update(ACME, { status: 'suspended' }),
    ).resolves.toMatchObject({ status: 'suspended', selfSignup: false });
    expect(repo.update).toHaveBeenCalledWith(ACME, { status: 'suspended' });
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
    repo.update.mockResolvedValue({ _id: 'acme', name: 'B', status: 'active' });
    cache.del.mockRejectedValue(new Error('redis down'));
    await expect(directory.update(ACME, { name: 'B' })).resolves.toMatchObject({
      name: 'B',
    });
  });

  it('pages tenants from the store', async () => {
    repo.page.mockResolvedValue([
      { _id: 'acme', name: 'Acme', status: 'active' },
    ]);
    await expect(directory.list(20, 10)).resolves.toMatchObject([{ id: ACME }]);
    expect(repo.page).toHaveBeenCalledWith(20, 10);
  });
});
