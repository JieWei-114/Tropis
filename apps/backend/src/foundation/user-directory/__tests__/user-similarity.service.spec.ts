import { toTenantId } from '../../../kernel/keyspace';
import { VECTOR_DIMENSIONS } from '../../../infrastructure/vector/vector.port';
import { VectorClient } from '../../../infrastructure/vector/vector.client';
import { InMemoryVectorDriver } from '../../../infrastructure/vector/__tests__/in-memory-vector.driver';
import {
  buildEmbedding,
  UserSimilarityService,
} from '../services/user-similarity.service';

describe('UserSimilarityService', () => {
  const ACME = toTenantId('acme');
  const GLOBEX = toTenantId('globex');
  const profile = (name: string, age: number) => ({
    name,
    email: `${name.toLowerCase()}@example.com`,
    age,
    status: 'active',
    loginCount: 3,
  });
  let service: UserSimilarityService;

  beforeEach(() => {
    service = new UserSimilarityService(
      new VectorClient(new InMemoryVectorDriver()),
    );
  });

  it('builds an embedding of the stored width', () => {
    expect(buildEmbedding(profile('Ada', 36))).toHaveLength(VECTOR_DIMENSIONS);
  });

  it('finds similar users of the same tenant only, excluding the probe', async () => {
    await service.upsert(ACME, 'ada', profile('Ada', 36));
    await service.upsert(ACME, 'ava', profile('Ava', 35));
    await service.upsert(GLOBEX, 'amy', profile('Amy', 36));

    const similar = await service.findSimilar(ACME, 'ada', 5);
    expect(similar.map((s) => s.userId)).toEqual(['ava']);
  });

  it('places alike users close together, the same way every time', async () => {
    await service.upsert(ACME, 'old-1', profile('Ada', 90));
    await service.upsert(ACME, 'old-2', profile('Ava', 89));
    await service.upsert(ACME, 'young', profile('Ann', 18));
    await service.upsert(GLOBEX, 'other', profile('Amy', 36));

    const points = await service.points(ACME, 100);

    const at = new Map(points.map((p) => [p.userId, p]));
    const apart = (a: string, b: string) =>
      Math.hypot(at.get(a)!.x - at.get(b)!.x, at.get(a)!.y - at.get(b)!.y);
    expect(at.has('other')).toBe(false);
    expect(apart('old-1', 'old-2')).toBeLessThan(apart('old-1', 'young'));
    expect(points.every((p) => Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1)).toBe(
      true,
    );
    expect(await service.points(ACME, 100)).toEqual(points);
  });

  it('returns nothing for a user without a stored vector', async () => {
    await expect(service.findSimilar(ACME, 'nobody')).resolves.toEqual([]);
  });

  it('rejects write failures so the projection redelivers, and degrades reads', async () => {
    const failing = new UserSimilarityService({
      upsert: () => Promise.reject(new Error('down')),
      get: () => Promise.reject(new Error('down')),
      similar: () => Promise.reject(new Error('down')),
      list: () => Promise.reject(new Error('down')),
      delete: () => Promise.reject(new Error('down')),
      health: () => Promise.reject(new Error('down')),
    });
    await expect(failing.upsert(ACME, 'a', profile('A', 1))).rejects.toThrow(
      'down',
    );
    await expect(failing.remove(ACME, 'a')).rejects.toThrow('down');
    await expect(failing.findSimilar(ACME, 'a')).resolves.toEqual([]);
  });
});
