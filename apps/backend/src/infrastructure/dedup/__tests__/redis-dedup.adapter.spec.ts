import type Redis from 'ioredis';
import { defineKey } from '../../../common/keyspace';
import { RedisDedupAdapter } from '../adapters/redis/redis-dedup.adapter';

const KEY = defineKey({
  capability: 'dedup',
  module: 'test',
  name: 'event',
  version: 'v1',
});

interface PipelineStub {
  set: jest.Mock;
  dedupClaim: jest.Mock;
  dedupExtendIfOwner: jest.Mock;
  dedupReleaseIfOwner: jest.Mock;
  exec: jest.Mock;
}

function redisWith(replies: [Error | null, unknown][] | Error) {
  const del = jest.fn(() => Promise.resolve(1));
  // Each defined command recorded as [name, numberOfKeys, key, ...args].
  const evals: unknown[][] = [];
  const command = (name: string) =>
    jest.fn((...args: unknown[]) => {
      evals.push([name, 1, ...args]);
      return pipeline;
    });
  const pipeline: PipelineStub = {
    set: jest.fn().mockReturnThis(),
    dedupClaim: command('dedupClaim'),
    dedupExtendIfOwner: command('dedupExtendIfOwner'),
    dedupReleaseIfOwner: command('dedupReleaseIfOwner'),
    exec: jest.fn(() =>
      replies instanceof Error
        ? Promise.reject(replies)
        : Promise.resolve(replies),
    ),
  };
  const redis = {
    pipeline: () => pipeline,
    del,
    defineCommand: jest.fn(),
  } as unknown as Redis;
  return { adapter: new RedisDedupAdapter(redis), del, pipeline, evals };
}

describe('RedisDedupAdapter.claimMany', () => {
  const keys = ['a', 'b', 'c'].map((id) => KEY.global(id));

  it('releases, owner-checked, the claims it won when another claim of the call fails', async () => {
    // Arrange
    const boom = new Error('OOM');
    const { adapter, del, pipeline, evals } = redisWith([
      [null, 'claimed'],
      [boom, null],
      [null, 'claimed'],
    ]);

    // Act / Assert
    await expect(adapter.claimMany(keys, 30, 'owner')).rejects.toBe(boom);
    expect(del).not.toHaveBeenCalled();
    const releases = evals.slice(keys.length);
    expect(releases.map((e) => e[2])).toEqual([keys[0], keys[2]]);
    expect(releases.every((e) => e[3] === 'owner')).toBe(true);
    expect(pipeline.set).not.toHaveBeenCalled();
  });

  it('claims through one script per key, repeatable only by a named owner', async () => {
    // Arrange
    const { adapter, evals } = redisWith([
      [null, 'claimed'],
      [null, 'busy'],
      [null, 'seen'],
    ]);

    // Act
    const won = await adapter.claimMany(keys, 30, 'owner');

    // Assert
    expect(won).toEqual([true, false, false]);
    expect(evals.map((e) => e.slice(2))).toEqual(
      keys.map((k) => [k, 'owner', 30, '1']),
    );
  });

  it('does not let an anonymous claim repeat itself', async () => {
    const { adapter, evals } = redisWith([[null, 'claimed']]);
    await adapter.claimMany([keys[0]], 30);
    expect(evals[0].slice(3)).toEqual(['1', 30, '0']);
  });

  it('releases its own claims best-effort when the round trip fails', async () => {
    const lost = new Error('connection lost');
    const { adapter, evals } = redisWith(lost);
    await expect(adapter.claimMany(keys, 30, 'owner')).rejects.toBe(lost);
    const releases = evals.slice(keys.length);
    expect(releases.map((e) => e[2])).toEqual(keys);
    expect(releases.every((e) => e[3] === 'owner')).toBe(true);
  });
});
