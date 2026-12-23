import { Module } from '@nestjs/common';
import { RpcModule } from '../../transport/rpc/rpc.module';
import { TokenVerifierModule } from '../../foundation/auth/token-verifier.module';
import { HealthRpcModule } from '../../foundation/health/health-rpc.module';
import { UserInternalModule } from '../../foundation/user/user-internal.module';
import { CoreModule } from '../shared/core.module';

/**
 * Internal role: the internal-tier RPC listener only, reachable inside the
 * cluster. TokenVerifierModule gives the RPC server its token
 * check; nothing here can issue a token.
 */
@Module({
  imports: [
    CoreModule,
    TokenVerifierModule,
    RpcModule.forRoot(),
    HealthRpcModule,
    UserInternalModule,
  ],
})
export class InternalModule {}
