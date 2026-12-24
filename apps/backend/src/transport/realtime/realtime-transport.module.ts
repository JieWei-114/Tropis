import { Module } from '@nestjs/common';
import { AuditModule } from '../../common/audit/audit.module';
import { RateLimitModule } from '../../infrastructure/ratelimit/ratelimit.module';
import { FlagsModule } from '../../infrastructure/flags/flags.module';
import { RealtimeModule } from '../../infrastructure/realtime/realtime.module';
import { AuthzModule } from '../http/authz/authz.module';
import { RealtimeEventsController } from './controllers/realtime-events.controller';
import { PresenceGateway } from './gateways/presence.gateway';
import { RealtimeConnections } from './services/realtime-connections.service';

/**
 * Holds the client connections (realtime role only): the event stream and the
 * presence socket. Producers never reach in here; they publish through
 * REALTIME from any role. Tokens are verified through TOKEN_VERIFIER
 * (kernel/auth), which the role's global TokenVerifierModule provides: a
 * transport never imports a business module.
 */
@Module({
  imports: [
    FlagsModule.forRoot(),
    RealtimeModule.forRoot(),
    RateLimitModule.forRoot(),
    AuthzModule,
    AuditModule,
  ],
  controllers: [RealtimeEventsController],
  providers: [PresenceGateway, RealtimeConnections],
  exports: [RealtimeConnections],
})
export class RealtimeTransportModule {}
