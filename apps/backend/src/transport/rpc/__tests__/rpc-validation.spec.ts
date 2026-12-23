import { DiscoveryModule } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { ServiceImpl } from '@connectrpc/connect';
import type { Type } from '@nestjs/common';
import { AuditLogService } from '../../../common/audit/audit-log.service';
import { Authorize } from '../../http/authz/authorize.decorator';
import { AuthorizationService } from '../../http/authz/authorization.service';
import { TOKEN_VERIFIER } from '../../../kernel/auth/token-verifier.port';
import { Public } from '../../http/decorators/public.decorator';
import { POLICY } from '../../../infrastructure/policy/policy.port';
import { RATE_LIMIT } from '../../../infrastructure/ratelimit/ratelimit.port';
import { RpcAuthzService } from '../rpc-authz.service';
import { RpcServer, type RpcServerOptions } from '../rpc-server.service';
import { RpcService } from '../rpc-service.decorator';
import { RpcValidate } from '../rpc-validate.decorator';
import { TrackingService } from '../../../gen/tracking/v1/tracking_pb';
import { HealthService } from '../../../gen/health/v1/health_pb';
import { AnalyticsService } from '../../../gen/analytics/v1/analytics_pb';
import { UserInternalService } from '../../../gen/user/internal/v1/user_internal_pb';
import { policyMock } from '../../../infrastructure/policy/__tests__/policy-doubles';

class InsightsDto {}

@RpcService(TrackingService)
class UncheckedTracking implements ServiceImpl<typeof TrackingService> {
  @Authorize('tracking', 'read')
  getInsights() {
    return {};
  }
}

@RpcService(TrackingService)
class UndeclaredTracking implements ServiceImpl<typeof TrackingService> {
  @RpcValidate(InsightsDto)
  getInsights() {
    return {};
  }
}

@RpcService(TrackingService)
class ContradictoryTracking implements ServiceImpl<typeof TrackingService> {
  @Public()
  @Authorize('tracking', 'read')
  @RpcValidate(InsightsDto)
  getInsights() {
    return {};
  }
}

@RpcService(HealthService)
class UndeclaredHealth implements ServiceImpl<typeof HealthService> {
  check() {
    return { status: 'ok' };
  }
}

@RpcService(UserInternalService, { tiers: ['internal'] })
class InternalUsers {
  @RpcValidate(InsightsDto)
  getUserByEmail() {
    return {};
  }
}

/** Serves AnalyticsService but implements one of its four methods. */
@RpcService(AnalyticsService)
class PartialAnalytics {
  @Public()
  @RpcValidate(InsightsDto)
  createEvent() {
    return {};
  }
}

const OPTIONS: RpcServerOptions = {
  reflection: false,
  corsOrigins: [],
  maxInFlight: 1,
};

async function startWith(
  handler: Type<object>,
  options: Partial<RpcServerOptions> = {},
  config: Record<string, string> = {},
): Promise<unknown> {
  const moduleRef = await Test.createTestingModule({
    imports: [DiscoveryModule],
    providers: [
      RpcServer,
      RpcAuthzService,
      AuthorizationService,
      handler,
      { provide: AuditLogService, useValue: { record: jest.fn() } },
      { provide: POLICY, useValue: policyMock() },
      { provide: TOKEN_VERIFIER, useValue: { verify: jest.fn() } },
      { provide: RATE_LIMIT, useValue: { hit: jest.fn() } },
      {
        provide: ConfigService,
        useValue: {
          getOrThrow: (key: string) => config[key] ?? 1,
          get: (key: string) => config[key],
        },
      },
    ],
  }).compile();
  const server = moduleRef.get(RpcServer);
  try {
    await server.start({ ...OPTIONS, ...options });
    return undefined;
  } catch (err) {
    return err;
  } finally {
    await server.stop();
    await moduleRef.close();
  }
}

describe('RpcServer startup checks', () => {
  // Every RPC must declare its input rules: a handler that takes fields
  // without @RpcValidate would accept anything a caller sends.
  it('refuses to start when a handler with request fields declares no @RpcValidate', async () => {
    expect(await startWith(UncheckedTracking)).toEqual(
      expect.objectContaining({
        message: expect.stringMatching(
          /UncheckedTracking\.getInsights.*@RpcValidate/,
        ) as string,
      }),
    );
  });

  // RPC is the primary API: a public method that names no access rule would
  // otherwise run for anyone.
  it.each([
    [
      UndeclaredTracking,
      /UndeclaredTracking\.getInsights: declares neither @Authorize nor @Public/,
    ],
    [UndeclaredHealth, /UndeclaredHealth\.check: declares neither/],
    [ContradictoryTracking, /declares both @Authorize and @Public/],
  ] as const)(
    'refuses to start when a public handler does not declare one access rule (%p)',
    async (handler, message) => {
      expect(await startWith(handler)).toEqual(
        expect.objectContaining({
          message: expect.stringMatching(message) as string,
        }),
      );
    },
  );

  // Reproduces the gap: a contract method with no handler started fine and
  // answered UNIMPLEMENTED at run time, to the first caller that tried it.
  it('refuses to start when a served contract method has no handler', async () => {
    expect(await startWith(PartialAnalytics)).toEqual(
      expect.objectContaining({
        message: expect.stringMatching(
          /PartialAnalytics serves tropis\.analytics\.v1\.AnalyticsService but has no handler for getStats, getRecent, getMinutelyStats/,
        ) as string,
      }),
    );
  });

  it('accepts an internal-only handler without either, its caller proven by the service token', async () => {
    expect(
      await startWith(
        InternalUsers,
        { internalPort: 0, host: '127.0.0.1' },
        { SERVICE_TOKEN: 's'.repeat(32) },
      ),
    ).toBeUndefined();
  });

  it('refuses to open the internal listener with no service caller configured', async () => {
    expect(
      await startWith(InternalUsers, { internalPort: 0, host: '127.0.0.1' }),
    ).toEqual(
      expect.objectContaining({
        message: expect.stringMatching(/needs a service caller/) as string,
      }),
    );
  });
});
