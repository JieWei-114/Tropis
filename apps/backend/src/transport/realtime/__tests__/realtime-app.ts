import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import { AuditLogService } from '../../../common/audit/audit-log.service';
import { JwtAuthGuard } from '../../../foundation/auth/guards/jwt-auth.guard';
import {
  RATE_LIMIT,
  type RateLimitPort,
} from '../../../infrastructure/ratelimit/ratelimit.port';
import { LocalPresenceAdapter } from '../../../infrastructure/realtime/adapters/local/local-presence.adapter';
import { LocalRealtimeAdapter } from '../../../infrastructure/realtime/adapters/local/local-realtime.adapter';
import {
  PRESENCE,
  REALTIME_FEED,
} from '../../../infrastructure/realtime/realtime.port';
import {
  TOKEN_VERIFIER,
  type Principal,
  type TokenVerifier,
} from '../../../kernel/auth/token-verifier.port';
import { AppError } from '../../../kernel/errors';
import { toTenantId } from '../../../kernel/keyspace';
import { AuthorizationService } from '../../http/authz/authorization.service';
import { flagsWithout } from '../../../infrastructure/flags/__tests__/flags-with';
import { FLAGS } from '../../../infrastructure/flags/flags.port';
import { RealtimeEventsController } from '../controllers/realtime-events.controller';
import { PresenceGateway } from '../gateways/presence.gateway';
import { RealtimeConnections } from '../services/realtime-connections.service';

/** `<tenant>|<user>[|<role,role>]` stands for that principal; anything else is refused. */
export const tokenOf = (tenant: string, user: string, ...roles: string[]) =>
  `${tenant}|${user}|${roles.join(',')}`;

/**
 * The realtime transport over real HTTP and Socket.IO, on local adapters:
 * what is stubbed is who the caller is and what the policy says (admins see
 * presence).
 */
export async function startRealtimeApp(config: Record<string, unknown> = {}) {
  const feed = new LocalRealtimeAdapter();
  const presence = new LocalPresenceAdapter();
  const verify = jest.fn((token: string): Promise<Principal> => {
    const [tenant, userId, roles = ''] = token.split('|');
    if (!userId) return Promise.reject(new AppError('AUTH_TOKEN_INVALID'));
    return Promise.resolve({
      userId,
      email: `${userId}@example.test`,
      roles: roles ? roles.split(',') : [],
      tenantId: toTenantId(tenant),
      jti: token,
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
  });
  const hit = jest.fn().mockResolvedValue({ allowed: true, resetSeconds: 0 });
  const allows = jest.fn(
    ({
      subject,
      resource,
    }: {
      subject: Pick<Principal, 'roles'>;
      resource: string;
    }) =>
      Promise.resolve(
        resource === 'presence' ? subject.roles.includes('admin') : true,
      ),
  );
  const audit = { record: jest.fn() };
  const flags = { isOn: jest.fn(flagsWithout().isOn) };
  const values: Record<string, unknown> = {
    RATE_LIMIT_TTL_MS: 60_000,
    RATE_LIMIT_DEFAULT: 100,
    RATE_LIMIT_AUTH: 5,
    RATE_LIMIT_REFRESH: 30,
    REALTIME_MAX_CONNECTIONS: 100,
    REALTIME_MAX_CONNECTIONS_PER_USER: 10,
    ...config,
  };
  const moduleRef = await Test.createTestingModule({
    controllers: [RealtimeEventsController],
    providers: [
      PresenceGateway,
      RealtimeConnections,
      { provide: APP_GUARD, useClass: JwtAuthGuard },
      { provide: REALTIME_FEED, useValue: feed },
      { provide: PRESENCE, useValue: presence },
      { provide: FLAGS, useValue: flags },
      {
        provide: TOKEN_VERIFIER,
        useValue: { verify } satisfies TokenVerifier,
      },
      {
        provide: RATE_LIMIT,
        useValue: { hit } as unknown as RateLimitPort,
      },
      { provide: AuthorizationService, useValue: { allows } },
      { provide: AuditLogService, useValue: audit },
      {
        provide: ConfigService,
        useValue: {
          get: (key: string) => values[key],
          getOrThrow: (key: string) => values[key],
        },
      },
    ],
  }).compile();
  const app: INestApplication<Server> = moduleRef.createNestApplication();
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  return {
    app,
    url: `http://127.0.0.1:${port}`,
    feed,
    presence,
    verify,
    hit,
    allows,
    audit,
    flags,
    connections: app.get(RealtimeConnections),
    gateway: app.get(PresenceGateway),
  };
}

export type RealtimeApp = Awaited<ReturnType<typeof startRealtimeApp>>;

export async function eventually(check: () => boolean, timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 10));
  }
}
