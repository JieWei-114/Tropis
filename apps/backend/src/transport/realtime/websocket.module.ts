import { Module } from '@nestjs/common';
import { NotificationGateway } from './gateways/notification.gateway';
import { RealtimeModule } from '../../infrastructure/realtime/realtime.module';
import { RateLimitModule } from '../../infrastructure/ratelimit/ratelimit.module';
import { AuditModule } from '../../common/audit/audit.module';
import { AuthzModule } from '../http/authz/authz.module';

/**
 * Holds client sockets (public role only). Producers never inject the
 * gateway; they publish through REALTIME from any role. The handshake
 * verifies tokens through TOKEN_VERIFIER (kernel/auth), which the global
 * AuthModule of the role provides: a transport never imports a business
 * module.
 */
@Module({
  imports: [
    RealtimeModule.forRoot(),
    RateLimitModule.forRoot(),
    AuthzModule,
    AuditModule,
  ],
  providers: [NotificationGateway],
})
export class WebsocketModule {}
