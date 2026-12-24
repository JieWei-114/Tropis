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
  LOCKOUT_EMAIL_MAX,
  LOCKOUT_MAX_ATTEMPTS,
  LOCKOUT_WINDOW_S,
  LOGIN_EMAIL_RATE_LIMIT,
  LOGIN_IP_RATE_LIMIT,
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

/**
 * Login lockout, per tenant (an email is unique within its tenant only).
 * Two failure counters in the ratelimit capability, each a 15-minute window:
 *   - email+IP  → LOCKOUT_MAX_ATTEMPTS (5)  — stops targeted brute force.
 *   - email     → LOCKOUT_EMAIL_MAX (30)     — stops an attacker rotating IPs,
 *     which on its own resets the per-IP counter.
 * When a failure brings a counter to its threshold, a lockout marker is set
 * in kv for the rest of that window; either marker ⇒ 429 before the password
 * is checked. A successful login starts the email+IP counter over.
 *
 * Every store failure fails OPEN — an unavailable store must not lock
 * everyone out. The per-email counter's DoS risk (an attacker locking a
 * victim) is bounded by the higher threshold.
 */
@Injectable()
export class LoginLockoutService implements CredentialAttempts {
  private readonly logger = createLogger('auth');

  constructor(
    @Inject(RATE_LIMIT) private readonly rateLimit: RateLimitPort,
    @Inject(KV) private readonly kv: KvPort,
  ) {}

  /** Throws AUTH_LOGIN_LOCKED when the email+IP or the email counter reached its limit. */
  async assertNotLocked(
    tenantId: TenantId,
    email: string,
    ip: string,
  ): Promise<void> {
    const normalized = email.toLowerCase();
    const left = Math.max(
      ...(await Promise.all([
        this.secondsLeft(
          LOGIN_LOCKOUT_KEY.forTenant(tenantId, 'ip', normalized, ip),
        ),
        this.secondsLeft(
          LOGIN_LOCKOUT_KEY.forTenant(tenantId, 'email', normalized),
        ),
      ])),
    );
    if (left > 0) {
      throw new AppError('AUTH_LOGIN_LOCKED', {
        metadata: { retryAfterSeconds: String(left) },
      });
    }
  }

  /** CredentialAttempts: the same check as login. */
  assertAllowed(tenantId: TenantId, email: string, ip: string): Promise<void> {
    return this.assertNotLocked(tenantId, email, ip);
  }

  /** Counts one failure on both counters, locking whichever reached its limit. */
  async recordFailure(
    tenantId: TenantId,
    email: string,
    ip: string,
  ): Promise<void> {
    const normalized = email.toLowerCase();
    await Promise.all([
      this.countFailure(
        LOGIN_IP_RATE_LIMIT.forTenant(tenantId, normalized, ip),
        IP_POLICY,
        LOGIN_LOCKOUT_KEY.forTenant(tenantId, 'ip', normalized, ip),
      ),
      this.countFailure(
        LOGIN_EMAIL_RATE_LIMIT.forTenant(tenantId, normalized),
        EMAIL_POLICY,
        LOGIN_LOCKOUT_KEY.forTenant(tenantId, 'email', normalized),
      ),
    ]);
  }

  /**
   * After a successful login: the typos before it no longer count. Only for
   * this email and IP; the counter across all IPs may hold someone else's
   * attack on the account, which its owner signing in does not end.
   */
  async reset(tenantId: TenantId, email: string, ip: string): Promise<void> {
    await this.rateLimit
      .reset(LOGIN_IP_RATE_LIMIT.forTenant(tenantId, email.toLowerCase(), ip))
      .catch(() => undefined); // it expires with its window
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

  private async countFailure(
    counter: RateLimitKey,
    policy: RateLimitPolicy,
    marker: KvKey,
  ): Promise<void> {
    try {
      const result = await this.rateLimit.hit(counter, policy);
      if (result.remaining === 0) {
        const ttlSeconds = Math.max(1, result.resetSeconds);
        await this.kv.set(marker, Date.now() + ttlSeconds * 1000, {
          ttlSeconds,
        });
      }
    } catch {
      // fail open — see class doc
    }
  }
}
