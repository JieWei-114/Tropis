import {
  Inject,
  Injectable,
  Module,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule, getDataSourceToken } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { SecretsModule } from '../../../secrets/secrets.module';
import { SECRETS, type SecretsPort } from '../../../secrets/secrets.port';
import { RELATIONAL } from '../../relational.port';
import { TypeOrmRelationalAdapter } from './typeorm-relational.adapter';
import {
  LEASE_RENEW_SHARE,
  PostgresCredentialRotation,
  resolvePostgresCredentials,
  type RotatablePool,
} from './postgres-credentials';

/** The lease of the credentials the pool was opened with (vault only). */
@Injectable()
export class PostgresLease {
  leaseSeconds: number | null = null;
}

@Module({ providers: [PostgresLease], exports: [PostgresLease] })
class PostgresLeaseModule {}

/** Renews leased pool credentials for as long as the app runs. */
@Injectable()
export class PostgresCredentialRenewal
  implements OnModuleInit, OnApplicationShutdown
{
  private rotation: PostgresCredentialRotation | null = null;

  constructor(
    @Inject(getDataSourceToken()) private readonly dataSource: DataSource,
    @Inject(SECRETS) private readonly secrets: SecretsPort,
    private readonly lease: PostgresLease,
  ) {}

  onModuleInit(): void {
    if (!this.lease.leaseSeconds) return;
    const pool = (
      this.dataSource.driver as unknown as { master: RotatablePool }
    ).master;
    this.rotation = new PostgresCredentialRotation(pool, () =>
      this.secrets.getDynamicDbCredentials(),
    );
    this.rotation.start(this.lease.leaseSeconds);
  }

  onApplicationShutdown(): void {
    this.rotation?.stop();
  }
}

/**
 * TLS for the pool: off unless POSTGRES_SSL=true, and then the server
 * certificate is always verified, against POSTGRES_SSL_CA (PEM) when set or
 * the system roots otherwise.
 */
export function postgresTls(
  config: ConfigService,
): false | { rejectUnauthorized: true; ca?: string } {
  if (config.getOrThrow<string>('POSTGRES_SSL') !== 'true') return false;
  const ca = config.get<string>('POSTGRES_SSL_CA');
  return ca
    ? { rejectUnauthorized: true, ca: ca.replace(/\\n/g, '\n') }
    : { rejectUnauthorized: true };
}

@Module({
  imports: [
    SecretsModule.forRoot(),
    PostgresLeaseModule,
    TypeOrmModule.forRootAsync({
      imports: [SecretsModule.forRoot(), PostgresLeaseModule],
      inject: [ConfigService, SECRETS, PostgresLease],
      useFactory: async (
        config: ConfigService,
        secrets: SecretsPort,
        lease: PostgresLease,
      ) => {
        // POSTGRES_CREDENTIALS picks one source and never falls back: leased
        // credentials that cannot be had fail boot. A lease is renewed
        // before it ends (PostgresCredentialRenewal), and no connection
        // outlives the share of it after which the renewal runs.
        const credentials = await resolvePostgresCredentials(
          config.getOrThrow<'static' | 'vault'>('POSTGRES_CREDENTIALS'),
          {
            username: config.getOrThrow<string>('POSTGRES_USER'),
            password: config.getOrThrow<string>('POSTGRES_PASSWORD'),
          },
          () => secrets.getDynamicDbCredentials(),
        );
        lease.leaseSeconds = credentials.leaseDurationSeconds ?? null;

        return {
          type: 'postgres',
          host: config.getOrThrow<string>('POSTGRES_HOST'),
          port: config.getOrThrow<number>('POSTGRES_PORT'),
          username: credentials.username,
          password: credentials.password,
          database: config.getOrThrow<string>('POSTGRES_DB'),
          autoLoadEntities: true,
          // Survive a slow-starting Postgres (k8s cold start, compose race)
          // without crash-looping the whole app: retry for ~90s, then keep the
          // pool alive across transient drops instead of tearing down.
          retryAttempts: config.getOrThrow<number>('POSTGRES_RETRY_ATTEMPTS'),
          retryDelay: config.getOrThrow<number>('POSTGRES_RETRY_DELAY'),
          keepConnectionAlive: true,
          // synchronize MUST stay false in all environments — use migrations.
          // NODE_ENV=production check is insufficient because a misconfigured staging env
          // could silently drop columns. Explicit opt-in via TYPEORM_SYNC=true for local dev only.
          synchronize: config.getOrThrow<boolean>('TYPEORM_SYNC') === true,
          ssl: postgresTls(config),
          // node-postgres Pool and client options (TypeORM passes `extra`).
          extra: {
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
            ...(lease.leaseSeconds
              ? {
                  maxLifetimeSeconds: Math.max(
                    1,
                    Math.floor(lease.leaseSeconds * LEASE_RENEW_SHARE),
                  ),
                }
              : {}),
          },
        };
      },
    }),
  ],
  providers: [
    PostgresCredentialRenewal,
    {
      provide: RELATIONAL,
      inject: [getDataSourceToken()],
      useFactory: (dataSource: DataSource) =>
        new TypeOrmRelationalAdapter(dataSource),
    },
  ],
  exports: [RELATIONAL],
})
export class TypeOrmRelationalModule {}
