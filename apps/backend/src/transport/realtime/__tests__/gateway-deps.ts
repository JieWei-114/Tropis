import type { ConfigService } from '@nestjs/config';
import type { AuditLogService } from '../../../common/audit/audit-log.service';
import type { TokenVerifier } from '../../../kernel/auth/token-verifier.port';
import type { RateLimitPort } from '../../../infrastructure/ratelimit/ratelimit.port';
import type { RealtimeTransport } from '../../../infrastructure/realtime/realtime.port';
import type { AuthorizationService } from '../../http/authz/authorization.service';
import { NotificationGateway } from '../gateways/notification.gateway';

/** The handshake's collaborators, each a jest mock that lets the client in. */
export function gatewayDeps(config: Record<string, unknown> = {}) {
  return {
    rateLimit: {
      hit: jest.fn().mockResolvedValue({ allowed: true, resetSeconds: 0 }),
    },
    authorization: { allows: jest.fn().mockResolvedValue(true) },
    audit: { record: jest.fn() },
    config: {
      get: (key: string) => config[key],
      getOrThrow: (key: string) =>
        config[key] ?? (key === 'RATE_LIMIT_TTL_MS' ? 60_000 : 100),
    },
  };
}

export type GatewayDeps = ReturnType<typeof gatewayDeps>;

export function newGateway(
  verifier: TokenVerifier,
  transport: Pick<RealtimeTransport, 'attach'>,
  deps: GatewayDeps = gatewayDeps(),
): NotificationGateway {
  return new NotificationGateway(
    verifier,
    transport as RealtimeTransport,
    deps.rateLimit as unknown as RateLimitPort,
    deps.authorization as unknown as AuthorizationService,
    deps.audit as unknown as AuditLogService,
    deps.config as unknown as ConfigService,
  );
}
