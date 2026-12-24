import type { CredentialAttempts } from '../../../kernel/auth/credential-attempts.port';
import { toTenantId } from '../../../kernel/keyspace';
import { InMemoryKvAdapter } from '../../../infrastructure/kv/__tests__/in-memory-kv.adapter';
import { InMemoryRateLimitAdapter } from '../../../infrastructure/ratelimit/__tests__/in-memory-ratelimit.adapter';
import {
  LoginLockoutService,
  LOCKOUT_MAX_ATTEMPTS,
  LOCKOUT_EMAIL_MAX,
  LOCKOUT_WINDOW_S,
} from '../services/login-lockout.service';

describe('LoginLockoutService', () => {
  let service: LoginLockoutService;
  let rateLimit: InMemoryRateLimitAdapter;
  let kv: InMemoryKvAdapter;

  const T = toTenantId('acme');
  const EMAIL = 'Alice@Example.com';
  const IP = '1.2.3.4';

  const fail = async (times: number, email = EMAIL, ip = IP) => {
    for (let i = 0; i < times; i++) await service.recordFailure(T, email, ip);
  };

  beforeEach(() => {
    rateLimit = new InMemoryRateLimitAdapter();
    kv = new InMemoryKvAdapter();
    service = new LoginLockoutService(rateLimit, kv);
  });

  describe('assertNotLocked', () => {
    it('passes while failures are below the threshold', async () => {
      await fail(LOCKOUT_MAX_ATTEMPTS - 1);
      await expect(
        service.assertNotLocked(T, EMAIL, IP),
      ).resolves.toBeUndefined();
    });

    it('locks an email+IP at the threshold, in any letter case, and says for how long', async () => {
      await fail(LOCKOUT_MAX_ATTEMPTS, 'ALICE@example.com');

      await expect(
        service.assertNotLocked(T, 'alice@EXAMPLE.com', IP),
      ).rejects.toMatchObject({
        code: 'AUTH_LOGIN_LOCKED',
        metadata: { retryAfterSeconds: String(LOCKOUT_WINDOW_S) },
      });
      // Not per IP alone: another account behind it may still sign in.
      await expect(
        service.assertNotLocked(T, 'bob@example.com', IP),
      ).resolves.toBeUndefined();
    });

    it('locks an email at its own threshold across rotating IPs', async () => {
      for (let i = 0; i < LOCKOUT_EMAIL_MAX; i++) {
        await service.recordFailure(T, EMAIL, `10.0.0.${i}`);
      }
      await expect(
        service.assertNotLocked(T, EMAIL, '192.168.1.1'),
      ).rejects.toMatchObject({ code: 'AUTH_LOGIN_LOCKED' });
    });
  });

  // Reproduces the gap: a wrong current password on a self email or
  // password change never counted toward the lockout.
  describe('as CredentialAttempts', () => {
    it('counts wrong current passwords toward the same lockout as login', async () => {
      const attempts: CredentialAttempts = service;
      for (let i = 0; i < LOCKOUT_MAX_ATTEMPTS; i++) {
        await attempts.assertAllowed(T, EMAIL, IP);
        await attempts.recordFailure(T, EMAIL, IP);
      }
      await expect(attempts.assertAllowed(T, EMAIL, IP)).rejects.toMatchObject({
        code: 'AUTH_LOGIN_LOCKED',
      });
      await expect(service.assertNotLocked(T, EMAIL, IP)).rejects.toMatchObject(
        { code: 'AUTH_LOGIN_LOCKED' },
      );
    });
  });

  // Reproduces the gap: four typos, a login and one more typo locked the user.
  it('starts over after a successful login, for that IP only', async () => {
    await fail(LOCKOUT_MAX_ATTEMPTS - 1);
    await service.reset(T, EMAIL, IP);
    await fail(1);
    await expect(
      service.assertNotLocked(T, EMAIL, IP),
    ).resolves.toBeUndefined();

    // Someone else's attempts on the account still count.
    for (let i = 0; i < LOCKOUT_EMAIL_MAX - LOCKOUT_MAX_ATTEMPTS; i++) {
      await service.recordFailure(T, EMAIL, `10.0.0.${i}`);
    }
    await expect(service.assertNotLocked(T, EMAIL, IP)).rejects.toMatchObject({
      code: 'AUTH_LOGIN_LOCKED',
    });
  });

  // Reproduces the gap: it always said 15 minutes.
  it('says how much of the lockout is left', async () => {
    jest.useFakeTimers();
    try {
      await fail(LOCKOUT_MAX_ATTEMPTS);
      jest.advanceTimersByTime((LOCKOUT_WINDOW_S - 60) * 1000);
      await expect(service.assertNotLocked(T, EMAIL, IP)).rejects.toMatchObject(
        { metadata: { retryAfterSeconds: '60' } },
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('fails open when a store is down', async () => {
    await fail(LOCKOUT_MAX_ATTEMPTS);
    jest.spyOn(kv, 'get').mockRejectedValue(new Error('down'));
    jest.spyOn(rateLimit, 'reset').mockRejectedValue(new Error('down'));
    jest.spyOn(rateLimit, 'hit').mockRejectedValue(new Error('down'));

    await expect(
      service.assertNotLocked(T, EMAIL, IP),
    ).resolves.toBeUndefined();
    await expect(service.recordFailure(T, EMAIL, IP)).resolves.toBeUndefined();
    await expect(service.reset(T, EMAIL, IP)).resolves.toBeUndefined();
  });
});
