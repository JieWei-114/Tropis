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

  const attempt = (right: boolean, email = EMAIL, ip = IP) =>
    service.attempt(T, email, ip, () => Promise.resolve(right));
  const fail = async (times: number, email = EMAIL, ip = IP) => {
    for (let i = 0; i < times; i++) await attempt(false, email, ip);
  };
  const attack = async (times = LOCKOUT_EMAIL_MAX) => {
    for (let i = 0; i < times; i++) await fail(1, EMAIL, `10.0.0.${i}`);
  };
  const locked = { code: 'AUTH_LOGIN_LOCKED' };

  beforeEach(() => {
    rateLimit = new InMemoryRateLimitAdapter();
    kv = new InMemoryKvAdapter();
    service = new LoginLockoutService(rateLimit, kv);
  });

  it('answers what the check says while failures are below the threshold', async () => {
    await fail(LOCKOUT_MAX_ATTEMPTS - 1);
    await expect(attempt(true)).resolves.toBe(true);
    await expect(attempt(false)).resolves.toBe(false);
  });

  it('locks an email+IP at the threshold, in any letter case, and says for how long', async () => {
    await fail(LOCKOUT_MAX_ATTEMPTS, 'ALICE@example.com');
    const check = jest.fn();

    await expect(
      service.attempt(T, 'alice@EXAMPLE.com', IP, check),
    ).rejects.toMatchObject({
      ...locked,
      metadata: { retryAfterSeconds: String(LOCKOUT_WINDOW_S) },
    });
    expect(check).not.toHaveBeenCalled();
    // Not per IP alone: another account behind it may still sign in.
    await expect(attempt(true, 'bob@example.com')).resolves.toBe(true);
  });

  // Reproduces the gap: the lockout was read before the slow password check
  // and counted after it, so guesses sent together were all tried.
  it('tries no more guesses than the limit when they come at once', async () => {
    const check = jest.fn(async () => {
      await new Promise((r) => setTimeout(r, 5));
      return false;
    });
    const answers = await Promise.allSettled(
      Array.from({ length: 40 }, () => service.attempt(T, EMAIL, IP, check)),
    );

    expect(check).toHaveBeenCalledTimes(LOCKOUT_MAX_ATTEMPTS);
    expect(
      answers.filter((a) => a.status === 'rejected').map((a) => a.reason),
    ).toEqual(
      Array(40 - LOCKOUT_MAX_ATTEMPTS).fill(expect.objectContaining(locked)),
    );
    // The refused ones do not lock the account for every other address.
    await expect(attempt(true, EMAIL, '192.168.1.1')).resolves.toBe(true);
  });

  it('locks an email at its own threshold across rotating IPs', async () => {
    await attack();
    await expect(attempt(true, EMAIL, '192.168.1.1')).rejects.toMatchObject(
      locked,
    );
  });

  // Reproduces the gap: 30 failures from a few addresses kept the owner out,
  // with the right password too.
  it('lets the owner in where they signed in before while others attack the account', async () => {
    await attempt(true);
    await attack();

    await expect(attempt(true)).resolves.toBe(true);
    // Their address is no way around the limit of its own.
    await fail(LOCKOUT_MAX_ATTEMPTS);
    await expect(attempt(true)).rejects.toMatchObject(locked);
  });

  it('does not count right passwords, nor checks that an outage cut short', async () => {
    for (let i = 0; i < LOCKOUT_EMAIL_MAX + 1; i++) {
      await attempt(true, EMAIL, `10.0.1.${i}`);
      await expect(
        service.attempt(T, EMAIL, IP, () => Promise.reject(new Error('down'))),
      ).rejects.toThrow('down');
    }
    await expect(attempt(true, EMAIL, '192.168.1.1')).resolves.toBe(true);
  });

  // Reproduces the gap: four typos, a login and one more typo locked the user.
  it('starts over after a successful login, for that IP only', async () => {
    await fail(LOCKOUT_MAX_ATTEMPTS - 1);
    await attempt(true);
    await fail(1);
    await expect(attempt(true)).resolves.toBe(true);

    // Someone else's attempts on the account still count.
    await attack(LOCKOUT_EMAIL_MAX - LOCKOUT_MAX_ATTEMPTS);
    await expect(attempt(true, EMAIL, '192.168.1.1')).rejects.toMatchObject(
      locked,
    );
  });

  // Reproduces the gap: it always said 15 minutes.
  it('says how much of the lockout is left', async () => {
    jest.useFakeTimers();
    try {
      await fail(LOCKOUT_MAX_ATTEMPTS);
      jest.advanceTimersByTime((LOCKOUT_WINDOW_S - 60) * 1000);
      await expect(attempt(true)).rejects.toMatchObject({
        metadata: { retryAfterSeconds: '60' },
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('fails open when a store is down', async () => {
    await fail(LOCKOUT_MAX_ATTEMPTS);
    const down = () => Promise.reject(new Error('down'));
    for (const method of ['get', 'set', 'exists'] as const) {
      jest.spyOn(kv, method).mockImplementation(down);
    }
    for (const method of ['hit', 'giveBack', 'reset'] as const) {
      jest.spyOn(rateLimit, method).mockImplementation(down);
    }

    await expect(attempt(true)).resolves.toBe(true);
    await expect(attempt(false)).resolves.toBe(false);
  });
});
