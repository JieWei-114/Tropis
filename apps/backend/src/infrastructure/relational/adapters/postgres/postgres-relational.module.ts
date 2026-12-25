import {
  Inject,
  Injectable,
  Module,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool, type PoolConfig } from 'pg';
import { createLogger } from '../../../../kernel/observability/logger';
import { measurePostgresPool } from '../../../connections/pool-metrics';
import { verifiedTls } from '../../../connections/tls';
import { SecretsModule } from '../../../secrets/secrets.module';
import { SECRETS, type SecretsPort } from '../../../secrets/secrets.port';
import { RELATIONAL } from '../../relational.port';
import { PostgresRelationalAdapter } from './postgres-relational.adapter';
import {
  LEASE_RENEW_SHARE,
  PostgresCredentialRotation,
  resolvePostgresCredentials,
  type RotatablePool,
} from './postgres-credentials';

const POSTGRES_POOL = Symbol('POSTGRES_POOL');

/** The pool, and the lease of the credentials it was opened with (vault only). */
interface OpenedPool {
  pool: Pool;
  leaseSeconds: number | null;
}

/**
 * The pool's options from POSTGRES_*. TLS is off unless POSTGRES_SSL=true.
 * With leased credentials no connection outlives the share of the lease after
 * which they are renewed.
 */
export function postgresPoolConfig(
  config: ConfigService,
  credentials: { username: string; password: string },
  leaseSeconds: number | null,
): PoolConfig {
  return {
    host: config.getOrThrow<string>('POSTGRES_HOST'),
    port: config.getOrThrow<number>('POSTGRES_PORT'),
    database: config.getOrThrow<string>('POSTGRES_DB'),
    user: credentials.username,
    password: credentials.password,
    application_name: 'tropis',
    ssl:
      config.getOrThrow<string>('POSTGRES_SSL') === 'true' &&
      verifiedTls(
        config.get<string>('POSTGRES_SSL_CA'),
        config.get<string>('MTLS_DIR'),
      ),
    max: config.getOrThrow<number>('POSTGRES_POOL_MAX'),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: config.getOrThrow<number>(
      'POSTGRES_CONNECTION_TIMEOUT_MS',
    ),
    statement_timeout: config.getOrThrow<number>(
      'POSTGRES_STATEMENT_TIMEOUT_MS',
    ),
    idle_in_transaction_session_timeout: config.getOrThrow<number>(
      'POSTGRES_IDLE_IN_TRANSACTION_TIMEOUT_MS',
    ),
    ...(leaseSeconds && {
      maxLifetimeSeconds: Math.max(
        1,
        Math.floor(leaseSeconds * LEASE_RENEW_SHARE),
      ),
    }),
  };
}

/** A pool that outlives the loss of its idle connections. */
export function createPostgresPool(options: PoolConfig): Pool {
  const pool = new Pool(options);
  measurePostgresPool(pool);
  // node-postgres reports a connection lost while idle (a restart, a failover)
  // as an 'error' event, which ends the process when nobody listens. The pool
  // has already dropped the connection; the next query opens a new one.
  pool.on('error', (err) =>
    createLogger('relational').warn(
      'idle-connection-lost',
      'An idle Postgres connection was lost; the next query opens another',
      {},
      err,
    ),
  );
  return pool;
}

/** Renews leased credentials while the app runs, and closes the pool. */
@Injectable()
export class PostgresPoolLifecycle
  implements OnModuleInit, OnApplicationShutdown
{
  private rotation: PostgresCredentialRotation | null = null;

  constructor(
    @Inject(POSTGRES_POOL) private readonly opened: OpenedPool,
    @Inject(SECRETS) private readonly secrets: SecretsPort,
  ) {}

  onModuleInit(): void {
    const { pool, leaseSeconds } = this.opened;
    if (!leaseSeconds) return;
    this.rotation = new PostgresCredentialRotation(
      pool as unknown as RotatablePool,
      () => this.secrets.getDynamicDbCredentials(),
    );
    this.rotation.start(leaseSeconds);
  }

  async onApplicationShutdown(): Promise<void> {
    this.rotation?.stop();
    await this.opened.pool.end().catch(() => undefined);
  }
}

/**
 * The pool connects on first use, so a Postgres that is slow or down does not
 * stop the boot: vectors are optional, the capability reports `down`, and it
 * works again as soon as the server answers.
 */
@Module({
  imports: [SecretsModule.forRoot()],
  providers: [
    {
      provide: POSTGRES_POOL,
      inject: [ConfigService, SECRETS],
      useFactory: async (
        config: ConfigService,
        secrets: SecretsPort,
      ): Promise<OpenedPool> => {
        // POSTGRES_CREDENTIALS picks one source and never falls back: leased
        // credentials that cannot be had fail boot.
        const credentials = await resolvePostgresCredentials(
          config.getOrThrow<'static' | 'vault'>('POSTGRES_CREDENTIALS'),
          {
            username: config.getOrThrow<string>('POSTGRES_USER'),
            password: config.getOrThrow<string>('POSTGRES_PASSWORD'),
          },
          () => secrets.getDynamicDbCredentials(),
        );
        const leaseSeconds = credentials.leaseDurationSeconds ?? null;
        return {
          pool: createPostgresPool(
            postgresPoolConfig(config, credentials, leaseSeconds),
          ),
          leaseSeconds,
        };
      },
    },
    PostgresPoolLifecycle,
    {
      provide: RELATIONAL,
      inject: [POSTGRES_POOL],
      useFactory: ({ pool }: OpenedPool) => new PostgresRelationalAdapter(pool),
    },
  ],
  exports: [RELATIONAL],
})
export class PostgresRelationalModule {}
