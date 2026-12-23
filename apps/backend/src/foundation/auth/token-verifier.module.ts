import { Global, Module } from '@nestjs/common';
import { TokenKeysModule } from '../../infrastructure/crypto/token-keys.module';
import { KvModule } from '../../infrastructure/kv/kv.module';
import { TOKEN_VERIFIER } from '../../kernel/auth/token-verifier.port';
import { TenantDirectoryModule } from '../tenant/tenant-directory.module';
import { UserModule } from '../user/user.module';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { TokenVerifierService } from './services/token-verifier.service';

/**
 * Checking access tokens, with public keys only: what every role that
 * serves callers needs. Issuing them is AuthModule, loaded only where people
 * sign in. Global so the RPC server, the HTTP guard and the WebSocket
 * gateway reach TOKEN_VERIFIER.
 */
@Global()
@Module({
  imports: [
    TokenKeysModule.forRoot(),
    KvModule.forRoot(),
    TenantDirectoryModule,
    UserModule,
  ],
  providers: [
    TokenVerifierService,
    { provide: TOKEN_VERIFIER, useExisting: TokenVerifierService },
    JwtAuthGuard,
  ],
  exports: [TOKEN_VERIFIER, JwtAuthGuard, TokenKeysModule],
})
export class TokenVerifierModule {}
