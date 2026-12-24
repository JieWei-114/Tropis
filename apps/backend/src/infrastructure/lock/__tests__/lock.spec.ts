import { defineKey } from '../../../kernel/keyspace';
import { CapabilityDisabledError } from '../../capability';
import { DisabledLockAdapter } from '../adapters/disabled/disabled-lock.adapter';
import type { LockPort } from '../lock.port';

describe('DisabledLockAdapter', () => {
  it('throws CapabilityDisabledError and reports disabled', async () => {
    const lock: LockPort = new DisabledLockAdapter();
    const key = defineKey({
      capability: 'lock',
      module: 'test',
      name: 'job',
      version: 'v1',
    }).global();
    await expect(lock.acquire(key, 1_000)).rejects.toBeInstanceOf(
      CapabilityDisabledError,
    );
    expect((await lock.health()).status).toBe('disabled');
  });
});
