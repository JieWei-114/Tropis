import { hash as argon2Hash } from '@node-rs/argon2';
import * as bcrypt from 'bcrypt';
import { LocalPasswordHasher } from '../adapters/local/local-password-hasher.adapter';

describe('LocalPasswordHasher', () => {
  const hasher = new LocalPasswordHasher();

  it('makes a salted argon2id hash with the current parameters', async () => {
    const [a, b] = await Promise.all([hasher.hash('pw'), hasher.hash('pw')]);
    expect(a).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(a).not.toBe(b);
    await expect(hasher.verify('pw', a)).resolves.toEqual({
      valid: true,
      needsRehash: false,
    });
    await expect(hasher.verify('other', a)).resolves.toEqual({
      valid: false,
      needsRehash: false,
    });
  });

  it.each([
    ['bcrypt', () => bcrypt.hash('pw', 4)],
    [
      'cheaper argon2id',
      () => argon2Hash('pw', { memoryCost: 8192, timeCost: 1, parallelism: 1 }),
    ],
  ])('accepts a %s hash and asks to replace it', async (_name, make) => {
    const old = await make();
    await expect(hasher.verify('pw', old)).resolves.toEqual({
      valid: true,
      needsRehash: true,
    });
    await expect(hasher.verify('other', old)).resolves.toEqual({
      valid: false,
      needsRehash: false,
    });
  });

  it('never matches when there is no hash', async () => {
    for (const none of [null, '']) {
      await expect(hasher.verify('', none)).resolves.toEqual({
        valid: false,
        needsRehash: false,
      });
    }
  });
});
