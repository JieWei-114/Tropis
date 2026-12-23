import { Module } from '@nestjs/common';
import { RealtimeTransportModule } from '../../transport/realtime/realtime-transport.module';
import { CoreModule } from '../shared/core.module';
import { HttpEdgeModule } from '../shared/http-edge.module';

/**
 * Realtime role: the client connections that stay open, the event stream and
 * the presence socket. Apart from the public role because they scale by
 * connections held, not by requests served, and because every deploy of the
 * API would otherwise cut every one of them. It verifies tokens and can issue
 * none.
 */
@Module({ imports: [CoreModule, HttpEdgeModule, RealtimeTransportModule] })
export class RealtimeRoleModule {}
