import { AppError } from '../../kernel/errors';
import {
  createLogger,
  type LogFields,
} from '../../kernel/observability/logger';
import type {
  RateLimitPort,
  RateLimitResult,
} from '../../infrastructure/ratelimit/ratelimit.port';
import type { RateLimitKey } from '../../kernel/keyspace';

/** One counter to hit: its key and the limit over its window. */
export interface RateLimitHit {
  key: RateLimitKey;
  limit: number;
  windowSeconds: number;
}

/**
 * The rate-limit step every transport runs (README.md): hits each counter
 * and refuses with RATE_LIMITED (ResourceExhausted, `retryAfterSeconds` in
 * its ErrorInfo) when any is over its limit. An unavailable store lets the
 * request through: an unreachable store must not take the API down. That is
 * logged once per outage and once when it recovers. One gate per transport,
 * so each logs its own outage.
 */
export class RateLimitGate {
  private readonly logger: ReturnType<typeof createLogger>;
  private storeDown = false;

  constructor(
    private readonly rateLimit: RateLimitPort,
    private readonly transport: 'http' | 'rpc' | 'websocket',
  ) {
    this.logger = createLogger(transport);
  }

  /**
   * `shared` is a counter others use too (the tenant's): hit only once `hits`
   * let the call through, or one user or key over its own limit would go on
   * using up everybody's.
   */
  async check(
    hits: readonly RateLimitHit[],
    fields: LogFields = {},
    shared?: RateLimitHit,
  ) {
    if (hits.length > 0) await this.count(hits, fields);
    if (shared) await this.count([shared], fields);
  }

  private async count(hits: readonly RateLimitHit[], fields: LogFields) {
    let results: RateLimitResult[];
    try {
      results = await Promise.all(
        hits.map((h) =>
          this.rateLimit.hit(h.key, {
            limit: h.limit,
            windowSeconds: h.windowSeconds,
          }),
        ),
      );
    } catch (err) {
      if (!this.storeDown) {
        this.storeDown = true;
        this.logger.warn(
          'throttle-store-unavailable',
          `${this.transport} rate limit store unavailable; requests are not rate limited until it is back`,
          fields,
          err,
        );
      }
      return;
    }
    if (this.storeDown) {
      this.storeDown = false;
      this.logger.info(
        'throttle-store-recovered',
        `${this.transport} rate limiting resumed`,
      );
    }
    const denied = results.filter((r) => !r.allowed);
    if (denied.length > 0) {
      const retryAfter = Math.max(1, ...denied.map((r) => r.resetSeconds));
      throw new AppError('RATE_LIMITED', {
        metadata: { retryAfterSeconds: String(Math.ceil(retryAfter)) },
      });
    }
  }
}
