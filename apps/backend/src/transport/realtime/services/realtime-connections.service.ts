import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditLogService } from '../../../common/audit/audit-log.service';
import { AUDIT_OUTCOME } from '../../../common/audit/audit.constants';
import {
  REALTIME_FEED,
  type RealtimeFeed,
} from '../../../infrastructure/realtime/realtime.port';
import { userRoom } from '../../../infrastructure/realtime/realtime.rooms';
import {
  TOKEN_VERIFIER,
  type Principal,
  type TokenVerifier,
} from '../../../kernel/auth/token-verifier.port';
import { AppError, isAppErrorLike } from '../../../kernel/errors/app-error';
import type { TenantId } from '../../../kernel/keyspace';
import { createLogger, gauge } from '../../../kernel/observability';

export const REALTIME_CONNECTIONS_METRIC = 'tropis_realtime_connections';

/** How often open connections are re-verified (revocation, account status, roles). */
export const REVALIDATE_INTERVAL_MS = 60_000;
/** Connections re-verified at once per sweep, so a sweep cannot flood the stores. */
export const REVALIDATE_CONCURRENCY = 20;
/** Longest single timer; a later expiry is armed again when it fires. */
const MAX_TIMER_MS = 2 ** 31 - 1;

export type RealtimeTransportName = 'sse' | 'ws';

export interface ConnectionRequest {
  transport: RealtimeTransportName;
  principal: Principal;
  token: string;
  traceId: string;
  /** Ends the connection towards the client, who may reconnect. */
  end: () => void;
  /** The user's roles are not what they were. */
  onRolesChanged?: (principal: Principal) => void | Promise<void>;
}

export interface OpenConnection {
  /** Forgets the connection; call it once the client is gone. */
  release(): void;
}

interface Held extends ConnectionRequest {
  expiry?: NodeJS.Timeout;
}

/**
 * Verification failures that end a session. Anything else (a store outage
 * answering SERVICE_UNAVAILABLE, say) keeps the connection until a later
 * sweep can decide.
 */
export function endsSession(err: unknown): boolean {
  if (!isAppErrorLike(err)) return false;
  return err.code.startsWith('AUTH_') || err.code === 'TENANT_INACTIVE';
}

const sameRoles = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((role) => b.includes(role));

/**
 * Every client connection this process holds, event streams and sockets
 * alike, and the rules they share. A request is checked once; a connection
 * stays open for hours, so what let it in is checked again: it ends when its
 * token expires and when a sweep finds the session over (logout, suspension,
 * deletion, an inactive tenant), and hears when the user's roles changed. A
 * suspended tenant's connections end at once (onDisconnect), not at the sweep.
 */
@Injectable()
export class RealtimeConnections
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = createLogger('realtime');
  private readonly open = new Set<Held>();
  private readonly perUser = new Map<string, number>();
  private readonly gauge = gauge(
    REALTIME_CONNECTIONS_METRIC,
    'Client connections held open, by transport',
    ['transport'],
  );
  private readonly max: number;
  private readonly maxPerUser: number;
  private sweep?: NodeJS.Timeout;
  private sweeping = false;
  private closing = false;

  constructor(
    @Inject(TOKEN_VERIFIER) private readonly verifier: TokenVerifier,
    @Inject(REALTIME_FEED) private readonly feed: RealtimeFeed,
    private readonly audit: AuditLogService,
    config: ConfigService,
  ) {
    this.max = config.getOrThrow<number>('REALTIME_MAX_CONNECTIONS');
    this.maxPerUser = config.getOrThrow<number>(
      'REALTIME_MAX_CONNECTIONS_PER_USER',
    );
  }

  async onApplicationBootstrap(): Promise<void> {
    this.sweep = setInterval(() => void this.tick(), REVALIDATE_INTERVAL_MS);
    this.sweep.unref();
    await this.feed.onDisconnect((tenantId) => this.endTenant(tenantId));
  }

  onModuleDestroy(): void {
    clearInterval(this.sweep);
  }

  /**
   * Counts a verified client in, or throws: SERVICE_UNAVAILABLE when this
   * process is full or shutting down, RATE_LIMITED when the user holds too
   * many.
   */
  admit(request: ConnectionRequest): OpenConnection {
    const { principal, transport } = request;
    const user = userRoom(principal.tenantId, principal.userId);
    const held = this.perUser.get(user) ?? 0;
    try {
      if (this.closing || this.open.size >= this.max) {
        throw new AppError('SERVICE_UNAVAILABLE', {
          detail: 'The server holds its maximum of connections; retry',
        });
      }
      if (held >= this.maxPerUser) {
        throw new AppError('RATE_LIMITED', {
          detail: 'This account holds its maximum of open connections',
          metadata: { retryAfterSeconds: '30' },
        });
      }
    } catch (err) {
      const { code } = err as AppError;
      this.logger.warn('connection-refused', 'Realtime connection refused', {
        'error.code': code,
        'realtime.transport': transport,
        'realtime.connections': this.open.size,
        'user.id': principal.userId,
        tenantId: principal.tenantId,
      });
      this.record(request, code);
      throw err;
    }
    const connection: Held = { ...request };
    this.open.add(connection);
    this.perUser.set(user, held + 1);
    this.gauge.inc({ transport });
    this.armExpiry(connection);
    this.record(request);
    return {
      release: () => {
        if (!this.open.delete(connection)) return;
        clearTimeout(connection.expiry);
        const left = (this.perUser.get(user) ?? 1) - 1;
        if (left > 0) this.perUser.set(user, left);
        else this.perUser.delete(user);
        this.gauge.dec({ transport });
      },
    };
  }

  /** Audits a connection attempt; `error` says why it was refused. */
  record(
    request: Pick<ConnectionRequest, 'transport' | 'traceId'> & {
      principal?: Principal;
    },
    error?: string,
  ): void {
    this.audit.record({
      action: 'realtime.connect',
      actorUserId: request.principal?.userId ?? '',
      tenantId: request.principal?.tenantId,
      resource: 'realtime',
      transport: request.transport === 'ws' ? 'ws' : 'http',
      outcome: error ? AUDIT_OUTCOME.ERROR : AUDIT_OUTCOME.SUCCESS,
      ...(error && { error }),
      traceId: request.traceId,
      timestamp: new Date(),
    });
  }

  /**
   * Ends every connection and refuses new ones: a stream never finishes by
   * itself, so shutdown would otherwise wait out its whole drain time. The
   * clients reconnect to another pod and resume.
   */
  closeAll(): void {
    this.closing = true;
    for (const connection of [...this.open]) connection.end();
  }

  private endTenant(tenantId: TenantId): void {
    const ended = [...this.open].filter(
      ({ principal }) => principal.tenantId === tenantId,
    );
    for (const connection of ended) connection.end();
    if (ended.length) {
      this.logger.info(
        'tenant-disconnected',
        'Ended the open connections of a tenant',
        { tenantId, 'realtime.connections': ended.length },
      );
    }
  }

  /** One sweep at a time: a tick that finds the last one running is skipped. */
  private async tick(): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      await this.revalidate();
    } finally {
      this.sweeping = false;
    }
  }

  /** Re-verifies every open connection, REVALIDATE_CONCURRENCY at a time. */
  async revalidate(): Promise<void> {
    const connections = [...this.open];
    let deferred = 0;
    let next = 0;
    const worker = async () => {
      while (next < connections.length) {
        const connection = connections[next++];
        if (!this.open.has(connection)) continue;
        try {
          const current = await this.verifier.verify(connection.token);
          const before = connection.principal.roles;
          connection.principal = current;
          if (!sameRoles(before, current.roles)) {
            await connection.onRolesChanged?.(current);
          }
        } catch (err) {
          if (endsSession(err)) connection.end();
          else deferred += 1;
        }
      }
    };
    await Promise.all(
      Array.from(
        { length: Math.min(REVALIDATE_CONCURRENCY, connections.length) },
        worker,
      ),
    );
    if (deferred) {
      this.logger.warn(
        'revalidation-deferred',
        'Connections could not be re-verified; they stay open until a later sweep',
        { 'realtime.connections_unverified': deferred },
      );
    }
  }

  private armExpiry(connection: Held): void {
    const left = connection.principal.exp * 1000 - Date.now();
    connection.expiry = setTimeout(
      () => {
        if (connection.principal.exp * 1000 > Date.now()) {
          this.armExpiry(connection);
        } else {
          connection.end();
        }
      },
      Math.max(0, Math.min(left, MAX_TIMER_MS)),
    );
    connection.expiry.unref();
  }
}
