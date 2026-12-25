import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../../kernel/errors';
import { createLogger } from '../../../kernel/observability/logger';
import type { KvKey, RateLimitKey, TenantId } from '../../../kernel/keyspace';
import type { CredentialAttempts } from '../../../kernel/auth/credential-attempts.port';
import { KV, type KvPort } from '../../../infrastructure/kv/kv.port';
import {
  RATE_LIMIT,
  type RateLimitPolicy,
  type RateLimitPort,
  type RateLimitResult,
} from '../../../infrastructure/ratelimit/ratelimit.port';
import {
  KNOWN_ADDRESS_TTL_SECONDS,
  LOCKOUT_EMAIL_MAX,
  LOCKOUT_MAX_ATTEMPTS,
  LOCKOUT_WINDOW_S,
  LOGIN_EMAIL_RATE_LIMIT,
  LOGIN_IP_RATE_LIMIT,
  LOGIN_KNOWN_ADDRESS_KEY,
  LOGIN_LOCKOUT_KEY,
  RPC_LOGIN_RATE_LIMIT,
  RPC_LOGIN_RATE_LIMIT_POLICY,
} from '../constants/auth.constants';

export { LOCKOUT_EMAIL_MAX, LOCKOUT_MAX_ATTEMPTS, LOCKOUT_WINDOW_S };

const IP_POLICY: RateLimitPolicy = {
  limit: LOCKOUT_MAX_ATTEMPTS,
  windowSeconds: LOCKOUT_WINDOW_S,
};
const EMAIL_POLICY: RateLimitPolicy = {
  limit: LOCKOUT_EMAIL_MAX,
  windowSeconds: LOCKOUT_WINDOW_S,
};

/** An email, or an email with an address, as the lockout counts it. */
interface Counted {
  counter: RateLimitKey;
  marker: KvKey;
  policy: RateLimitPolicy;
}

/**
 * Login lockout, per tenant (an email is unique within its tenant only).
 * Two counters of wrong passwords in the ratelimit capability, each a
 * 15-minute window:
 *   - email+IP  → LOCKOUT_MAX_ATTEMPTS (5)  — stops targeted brute force.
 *   - email     → LOCKOUT_EMAIL_MAX (30)     — stops an attacker rotating IPs,
 *     which on its own resets the per-IP counter.
 * An attempt counts before its password is checked and is taken off when the
 * password was right. When a wrong one brings a counter to its threshold, a
 * lockout marker is set in kv for the rest of that window; either marker ⇒
 * 429 before the password is checked. A right password starts the email+IP
 * counter over.
 *
 * Anyone can fill the per-email counter of somebody else, so an address the
 * account was signed in from in the last KNOWN_ADDRESS_TTL_SECONDS is not held
 * to it: the owner gets in where they usually do while the attack goes on.
 * Their own counter, email+IP, still holds there.
 *
 * Every store failure fails OPEN — an unavailable store must not lock
 * everyone out.
 */
@Injectable()
export class LoginLockoutService implements CredentialAttempts {
  private readonly logger = createLogger('auth');

  constructor(
    @Inject(RATE_LIMIT) private readonly rateLimit: RateLimitPort,
    @Inject(KV) private readonly kv: KvPort,
  ) {}

  async attempt(
    tenantId: TenantId,
    email: string,
    ip: string,
    check: () => Promise<boolean>,
  ): Promise<boolean> {
    const normalized = email.toLowerCase();
    const byAddress: Counted = {
      counter: LOGIN_IP_RATE_LIMIT.forTenant(tenantId, normalized, ip),
      marker: LOGIN_LOCKOUT_KEY.forTenant(tenantId, 'ip', normalized, ip),
      policy: IP_POLICY,
    };
    const byEmail: Counted = {
      counter: LOGIN_EMAIL_RATE_LIMIT.forTenant(tenantId, normalized),
      marker: LOGIN_LOCKOUT_KEY.forTenant(tenantId, 'email', normalized),
      policy: EMAIL_POLICY,
    };
    const known = LOGIN_KNOWN_ADDRESS_KEY.forTenant(tenantId, normalized, ip);
    const refuseEmail = async (secondsLeft: number): Promise<void> => {
      if (secondsLeft > 0 && !(await this.isKnown(known))) locked(secondsLeft);
    };

    const [addressLeft, emailLeft] = await Promise.all([
      this.secondsLeft(byAddress.marker),
      this.secondsLeft(byEmail.marker),
    ]);
    if (addressLeft > 0) locked(addressLeft);
    await refuseEmail(emailLeft);

    // One after the other: a guess its own address may not make must not
    // count against the account everywhere.
    const address = await this.count(byAddress);
    if (address?.allowed === false) locked(address.resetSeconds);
    const everywhere = await this.count(byEmail);
    if (everywhere?.allowed === false) {
      await refuseEmail(everywhere.resetSeconds);
    }

    let right: boolean;
    try {
      right = await check();
    } catch (err) {
      await this.quietly(this.rateLimit.giveBack(byAddress.counter));
      await this.quietly(this.rateLimit.giveBack(byEmail.counter));
      throw err;
    }
    if (right) {
      await Promise.all([
        // The typos before it no longer count. Only for this address: the
        // counter across all may hold someone else's attack on the account,
        // which its owner signing in does not end.
        this.quietly(this.rateLimit.reset(byAddress.counter)),
        this.quietly(this.rateLimit.giveBack(byEmail.counter)),
        this.quietly(
          this.kv.set(known, true, { ttlSeconds: KNOWN_ADDRESS_TTL_SECONDS }),
        ),
      ]);
    } else {
      await Promise.all([
        this.lockWhenSpent(byAddress, address),
        this.lockWhenSpent(byEmail, everywhere),
      ]);
    }
    return right;
  }

  /**
   * RPC Login attempt limit per email (10 per 60 s), counted atomically on
   * every attempt, on top of the lockout. Fails open when the ratelimit
   * store is unavailable.
   */
  async assertRpcLoginAllowed(
    tenantId: TenantId,
    email: string,
  ): Promise<void> {
    let result: RateLimitResult;
    try {
      result = await this.rateLimit.hit(
        RPC_LOGIN_RATE_LIMIT.forTenant(tenantId, email.toLowerCase()),
        RPC_LOGIN_RATE_LIMIT_POLICY,
      );
    } catch (err) {
      this.logger.warn(
        'login-rate-limit-unavailable',
        'RPC login rate limit unavailable; allowing the attempt',
        {},
        err,
      );
      return;
    }
    if (!result.allowed) {
      throw new AppError('RATE_LIMITED', {
        detail: 'Too many login attempts',
        metadata: { retryAfterSeconds: String(result.resetSeconds) },
      });
    }
  }

  /** Until a marker ends; 0 when there is none. It holds the time it ends. */
  private async secondsLeft(marker: KvKey): Promise<number> {
    try {
      const endsAt = await this.kv.get<number>(marker);
      if (endsAt === undefined) return 0;
      return Math.max(1, Math.ceil((endsAt - Date.now()) / 1000));
    } catch {
      return 0; // fail open — see class doc
    }
  }

  private async isKnown(address: KvKey): Promise<boolean> {
    try {
      return await this.kv.exists(address);
    } catch {
      return true; // fail open — see class doc
    }
  }

  private async count({
    counter,
    policy,
  }: Counted): Promise<RateLimitResult | undefined> {
    try {
      return await this.rateLimit.hit(counter, policy);
    } catch {
      return undefined; // fail open — see class doc
    }
  }

  private async lockWhenSpent(
    { marker }: Counted,
    counted: RateLimitResult | undefined,
  ): Promise<void> {
    if (counted?.remaining !== 0) return;
    const ttlSeconds = Math.max(1, counted.resetSeconds);
    await this.quietly(
      this.kv.set(marker, Date.now() + ttlSeconds * 1000, { ttlSeconds }),
    );
  }

  /** Fails open: what could not be written ends with its window. */
  private async quietly(write: Promise<unknown>): Promise<void> {
    await write.catch(() => undefined);
  }
}

function locked(secondsLeft: number): never {
  throw new AppError('AUTH_LOGIN_LOCKED', {
    metadata: { retryAfterSeconds: String(Math.max(1, secondsLeft)) },
  });
}
