import type Redis from 'ioredis';
import type { DedupKey } from '../../../../common/keyspace';
import {
  assertPositiveInteger,
  probeCapability,
  type CapabilityHealth,
} from '../../../capability';
import {
  ANONYMOUS_OWNER,
  type ClaimState,
  type DedupPort,
} from '../../dedup.port';

/**
 * Set-if-absent that a named owner may repeat: ioredis retries a command
 * whose reply was lost, and a plain SET NX would then read the owner's own
 * claim as a duplicate. ARGV: owner, ttl seconds, 1 when the owner is named.
 * Returns the ClaimState.
 */
const CLAIM = `local v = redis.call('get', KEYS[1])
if not v then
  redis.call('set', KEYS[1], ARGV[1], 'EX', ARGV[2])
  return 'claimed'
end
if ARGV[3] == '1' and v == ARGV[1] then
  return 'claimed'
end
local ttl = redis.call('ttl', KEYS[1])
if ttl == -1 or ttl > tonumber(ARGV[2]) then
  return 'seen'
end
return 'busy'`;

const EXTEND_IF_OWNER = `if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('expire', KEYS[1], ARGV[2])
end
return 0`;

const RELEASE_IF_OWNER = `if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
end
return 0`;

type Replies = [Error | null, unknown][] | null;

/**
 * The scripts as commands defined on the client: ioredis sends EVALSHA and
 * falls back to EVAL only when the server does not know the script yet,
 * instead of shipping the script text with every call.
 */
const COMMANDS = {
  dedupClaim: CLAIM,
  dedupExtendIfOwner: EXTEND_IF_OWNER,
  dedupReleaseIfOwner: RELEASE_IF_OWNER,
} as const;

type DedupPipeline = {
  [K in keyof typeof COMMANDS]: (...args: (string | number)[]) => DedupPipeline;
} & {
  expire(key: string, seconds: number): DedupPipeline;
  del(key: string): DedupPipeline;
  exec(): Promise<Replies>;
};

function defineCommands(redis: Redis): void {
  for (const [name, lua] of Object.entries(COMMANDS)) {
    if (!(name in redis)) redis.defineCommand(name, { numberOfKeys: 1, lua });
  }
}

function answers(replies: Replies, ok: (reply: unknown) => boolean): boolean[] {
  return (replies ?? []).map(([err, reply]) => {
    if (err) throw err;
    return ok(reply);
  });
}

/**
 * DedupPort over Redis: set-if-absent markers by Lua (repeatable by their
 * owner), owner-checked extend and release by Lua compare-and-act, every
 * *Many call one pipeline. claimMany is all or nothing: when any claim
 * errors, the claims it won are released (owner-checked) and the error
 * thrown.
 */
export class RedisDedupAdapter implements DedupPort {
  constructor(private readonly redis: Redis) {
    defineCommands(redis);
  }

  private pipeline(): DedupPipeline {
    return this.redis.pipeline() as unknown as DedupPipeline;
  }

  async claim(
    key: DedupKey,
    ttlSeconds: number,
    owner?: string,
  ): Promise<boolean> {
    return (await this.claimMany([key], ttlSeconds, owner))[0];
  }

  async claimMany(
    keys: readonly DedupKey[],
    ttlSeconds: number,
    owner = ANONYMOUS_OWNER,
  ): Promise<boolean[]> {
    const states = await this.claimEach(keys, ttlSeconds, owner);
    return states.map((state) => state === 'claimed');
  }

  claimStates(
    keys: readonly DedupKey[],
    ttlSeconds: number,
    owner: string,
  ): Promise<ClaimState[]> {
    return this.claimEach(keys, ttlSeconds, owner);
  }

  private async claimEach(
    keys: readonly DedupKey[],
    ttlSeconds: number,
    owner: string,
  ): Promise<ClaimState[]> {
    assertPositiveInteger(ttlSeconds, 'Dedup ttlSeconds');
    if (!keys.length) return [];
    const named = owner === ANONYMOUS_OWNER ? '0' : '1';
    const pipeline = this.pipeline();
    for (const key of keys) {
      pipeline.dedupClaim(key, owner, ttlSeconds, named);
    }
    let replies: Replies;
    try {
      replies = await pipeline.exec();
    } catch (err) {
      if (owner !== ANONYMOUS_OWNER) {
        await this.releaseMany(keys, owner).catch(() => undefined);
      }
      throw err;
    }
    const failure = (replies ?? []).find(([err]) => err)?.[0];
    if (failure) {
      // All or nothing: the claims this call did win are dropped again, so
      // a caller that sees the error leaves no key claimed behind it. The
      // release is owner-checked, so a key that was someone else's stays.
      const won = keys.filter((_, i) => replies?.[i]?.[1] === 'claimed');
      if (won.length) await this.releaseMany(won, owner).catch(() => undefined);
      throw failure;
    }
    return (replies ?? []).map(([, reply]) => reply as ClaimState);
  }

  async extend(
    key: DedupKey,
    ttlSeconds: number,
    owner?: string,
  ): Promise<boolean> {
    return (await this.extendMany([key], ttlSeconds, owner))[0];
  }

  async extendMany(
    keys: readonly DedupKey[],
    ttlSeconds: number,
    owner?: string,
  ): Promise<boolean[]> {
    assertPositiveInteger(ttlSeconds, 'Dedup ttlSeconds');
    if (!keys.length) return [];
    const pipeline = this.pipeline();
    for (const key of keys) {
      if (owner === undefined) pipeline.expire(key, ttlSeconds);
      else pipeline.dedupExtendIfOwner(key, owner, ttlSeconds);
    }
    return answers(await pipeline.exec(), (r) => r === 1);
  }

  async release(key: DedupKey, owner?: string): Promise<boolean> {
    return (await this.releaseMany([key], owner))[0];
  }

  async releaseMany(
    keys: readonly DedupKey[],
    owner?: string,
  ): Promise<boolean[]> {
    if (!keys.length) return [];
    const pipeline = this.pipeline();
    for (const key of keys) {
      if (owner === undefined) pipeline.del(key);
      else pipeline.dedupReleaseIfOwner(key, owner);
    }
    return answers(await pipeline.exec(), (r) => r === 1);
  }

  health(): Promise<CapabilityHealth> {
    return probeCapability('redis', () => this.redis.ping());
  }
}
