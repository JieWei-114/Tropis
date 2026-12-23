import type { DatabaseCredentials } from '../../../secrets/secrets.port';
import { createLogger } from '../../../../kernel/observability/logger';

const logger = createLogger('relational');

/**
 * Leased credentials are renewed after this share of the lease, and a pool
 * connection lives at most that long: a connection opened just before a
 * renewal is closed by 2/3 of the old lease, before Vault revokes its user.
 */
export const LEASE_RENEW_SHARE = 1 / 3;

/** Retry delay after a failed renewal (the old credentials still hold). */
export const RENEW_RETRY_MS = 30_000;

/** The part of a pg Pool the rotation touches: its options for new clients. */
export interface RotatablePool {
  options: { user?: string; password?: string };
}

/**
 * Keeps a pg pool on valid leased credentials. node-postgres builds every
 * new client from `pool.options`, so a renewal swaps the user and password
 * there; the pool's maxLifetimeSeconds (set from the same lease) retires the
 * connections opened under the old ones. A failed renewal is logged as an
 * error and retried every RENEW_RETRY_MS while the old lease still runs.
 */
export class PostgresCredentialRotation {
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(
    private readonly pool: RotatablePool,
    private readonly lease: () => Promise<DatabaseCredentials | null>,
  ) {}

  /** Schedules the first renewal for credentials with `leaseSeconds`. */
  start(leaseSeconds: number): void {
    this.schedule(leaseSeconds * LEASE_RENEW_SHARE * 1000);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Renews now; resolves with the delay until the next attempt. */
  async renew(): Promise<number> {
    let next: DatabaseCredentials | null = null;
    try {
      next = await this.lease();
    } catch (err) {
      logger.error(
        'db-credentials-renew-failed',
        'Leased database credentials could not be renewed; retrying',
        err,
        { 'retry.delay_ms': RENEW_RETRY_MS },
      );
      return RENEW_RETRY_MS;
    }
    if (!next) {
      logger.error(
        'db-credentials-renew-failed',
        'Vault issued no database credentials; retrying',
        undefined,
        { 'retry.delay_ms': RENEW_RETRY_MS },
      );
      return RENEW_RETRY_MS;
    }
    this.pool.options.user = next.username;
    this.pool.options.password = next.password;
    logger.info(
      'db-credentials-renewed',
      'New pool connections use renewed database credentials',
      { 'vault.lease_seconds': next.leaseDurationSeconds ?? 0 },
    );
    return next.leaseDurationSeconds
      ? next.leaseDurationSeconds * LEASE_RENEW_SHARE * 1000
      : 0;
  }

  private schedule(delayMs: number): void {
    if (this.stopped || delayMs <= 0) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.renew().then((next) => this.schedule(next));
    }, delayMs);
    this.timer.unref?.();
  }
}

/** The pool's credentials as POSTGRES_CREDENTIALS selects them; never a fallback. */
export async function resolvePostgresCredentials(
  source: 'static' | 'vault',
  staticCredentials: DatabaseCredentials,
  lease: () => Promise<DatabaseCredentials | null>,
): Promise<DatabaseCredentials> {
  if (source === 'static') return staticCredentials;
  const leased = await lease();
  if (!leased) {
    throw new Error(
      'POSTGRES_CREDENTIALS=vault but Vault issued no database credentials (check VAULT_ADDR, its auth and the database/roles/tropis-app role)',
    );
  }
  return leased;
}
