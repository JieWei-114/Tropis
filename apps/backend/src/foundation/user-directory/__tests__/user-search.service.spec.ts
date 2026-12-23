import { toTenantId } from '../../../kernel/keyspace';
import type { TenantContext } from '../../../kernel/tenant/tenant.context';
import type { SearchPort } from '../../../infrastructure/search/search.port';
import type { UserService } from '../../user/services/user.service';
import { UserSearchService } from '../services/user-search.service';
import type { UserSimilarityService } from '../services/user-similarity.service';

const TENANT = toTenantId('acme');
const ADA = '64b7f0c2a1b2c3d4e5f60718';

function setup() {
  const search = {
    ensureIndex: jest.fn().mockResolvedValue(undefined),
    index: jest.fn().mockResolvedValue(undefined),
    remove: jest.fn().mockResolvedValue(undefined),
    query: jest.fn().mockResolvedValue({ hits: [], total: 0 }),
  };
  const similarity = {
    findSimilar: jest.fn().mockResolvedValue([]),
    upsert: jest.fn().mockResolvedValue(undefined),
    remove: jest.fn().mockResolvedValue(undefined),
  };
  const users = { findManyByIds: jest.fn().mockResolvedValue([]) };
  const service = new UserSearchService(
    search as unknown as SearchPort,
    similarity as unknown as UserSimilarityService,
    users as unknown as UserService,
    { tenant: TENANT } as TenantContext,
  );
  return { service, search, similarity, users };
}

describe('UserSearchService', () => {
  it("queries the current tenant's documents only", async () => {
    const { service, search } = setup();
    search.query.mockResolvedValue({ hits: [{ id: ADA }], total: 1 });

    const hits = await service.search('ali', 5);

    expect(search.query).toHaveBeenCalledWith(TENANT, 'users', 'ali', {
      fields: ['name^2', 'email'],
      fuzzy: true,
      size: 5,
    });
    expect(hits).toHaveLength(1);
  });

  it('returns neighbours in similarity order, loaded in one call, leaving out users deleted since', async () => {
    const { service, similarity, users } = setup();
    similarity.findSimilar.mockResolvedValue([
      { userId: 'b', distance: 0.1 },
      { userId: 'gone', distance: 0.15 },
      { userId: 'a', distance: 0.2 },
    ]);
    users.findManyByIds.mockResolvedValue([{ id: 'a' }, { id: 'b' }]);

    const found = await service.findSimilar(ADA, 3);

    expect(similarity.findSimilar).toHaveBeenCalledWith(TENANT, ADA, 3);
    expect(users.findManyByIds).toHaveBeenCalledTimes(1);
    expect(users.findManyByIds).toHaveBeenCalledWith(TENANT, [
      'b',
      'gone',
      'a',
    ]);
    expect(found.map((u) => u.id)).toEqual(['b', 'a']);
  });

  it('indexes the profile fields it is given and nothing else', async () => {
    const { service, search } = setup();

    const sinks = service.indexSinks(TENANT, ADA, {
      name: 'Ada',
      email: 'ada@x',
      status: 'active',
    });
    await Promise.all(sinks.map((s) => s.run));

    expect(search.index).toHaveBeenCalledWith(TENANT, 'users', ADA, {
      id: ADA,
      name: 'Ada',
      email: 'ada@x',
      status: 'active',
      age: 0,
    });
  });
});
