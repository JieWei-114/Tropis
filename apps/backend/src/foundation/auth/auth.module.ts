import { Global, Module } from '@nestjs/common';
import { CREDENTIAL_ATTEMPTS } from '../../kernel/auth/credential-attempts.port';
import { TokenSignerModule } from '../../infrastructure/crypto/token-signer.module';
import { KvModule } from '../../infrastructure/kv/kv.module';
import { RateLimitModule } from '../../infrastructure/ratelimit/ratelimit.module';
import { IdentityModule } from '../identity/identity.module';
import { TenantDirectoryModule } from '../tenant/tenant-directory.module';
import { UserModule } from '../user/user.module';
import { AuthService } from './services/auth.service';
import { LoginLockoutService } from './services/login-lockout.service';
import { OAuthService } from './services/oauth.service';
import { SessionService } from './services/session.service';
import { TokenVerifierModule } from './token-verifier.module';

/**
 * Signing people in: the credential checks, sessions, and the keys that
 * issue tokens, without any transport (the endpoints are AuthApiModule).
 * Loaded by the public role only; a role that just checks tokens loads
 * TokenVerifierModule and never holds a private key. Global so the user
 * module reaches CREDENTIAL_ATTEMPTS without importing auth.
 */
@Global()
@Module({
  imports: [
    TokenVerifierModule,
    TokenSignerModule.forRoot(),
    KvModule.forRoot(),
    RateLimitModule.forRoot(),
    IdentityModule,
    TenantDirectoryModule,
    UserModule,
  ],
  providers: [
    AuthService,
    LoginLockoutService,
    { provide: CREDENTIAL_ATTEMPTS, useExisting: LoginLockoutService },
    SessionService,
    OAuthService,
  ],
  exports: [
    TokenVerifierModule,
    TokenSignerModule,
    AuthService,
    LoginLockoutService,
    OAuthService,
    CREDENTIAL_ATTEMPTS,
  ],
})
export class AuthModule {}
