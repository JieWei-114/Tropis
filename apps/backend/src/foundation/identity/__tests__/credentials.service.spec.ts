import * as bcrypt from 'bcrypt';
import { toTenantId } from '../../../kernel/keyspace';
import { testCredentials } from './test-credentials';

const ACME = toTenantId('acme');
const PASSWORD = 'password-1';

describe('CredentialsService', () => {
  let t: ReturnType<typeof testCredentials>;
  const verify = (id: string | null, password = PASSWORD) =>
    t.service.verifyPassword(ACME, id, password);

  beforeEach(async () => {
    t = testCredentials();
    t.accounts.set('u1', await t.service.prepare(PASSWORD));
    t.accounts.set('oauth', { provider: 'github', providerId: 'gh-1' });
  });

  it('accepts the right password only', async () => {
    await expect(verify('u1')).resolves.toBe(true);
    await expect(verify('u1', 'password-2')).resolves.toBe(false);
  });

  // The timing oracle: no lookup or hashing for an unknown account would
  // make its answer faster than a wrong password's.
  it.each([
    ['no account', null],
    ['an account without a password', 'oauth'],
  ])('does the same work for %s, and refuses', async (_label, id) => {
    await expect(verify(id)).resolves.toBe(false);
    expect(t.repository.findPasswordHash).toHaveBeenCalledTimes(1);
    expect(t.passwords.verify).toHaveBeenCalledWith(PASSWORD, null);
  });

  it('refuses the password of a deleted account', async () => {
    await t.service.markDeleted(ACME, 'u1', {} as never);
    await expect(verify('u1')).resolves.toBe(false);
  });

  it.each(['', 'short', undefined])(
    'refuses %p as a password on every path that sets one',
    async (password) => {
      await expect(t.service.prepare(password as string)).rejects.toMatchObject(
        { code: 'VALIDATION_FAILED' },
      );
    },
  );

  describe('a bcrypt hash from before argon2id', () => {
    beforeEach(async () => {
      t.accounts.set('u1', { passwordHash: await bcrypt.hash(PASSWORD, 4) });
    });

    it('is replaced when the right password is given', async () => {
      await expect(verify('u1')).resolves.toBe(true);
      expect(t.accounts.get('u1')?.passwordHash).toMatch(/^\$argon2id\$/);
    });

    it('is left alone by a wrong password', async () => {
      await expect(verify('u1', 'password-2')).resolves.toBe(false);
      expect(t.repository.replacePasswordHash).not.toHaveBeenCalled();
    });

    it('still works when the replacement fails', async () => {
      t.repository.replacePasswordHash.mockRejectedValue(new Error('down'));
      await expect(verify('u1')).resolves.toBe(true);
    });
  });
});
