import { Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { FlagsModule } from '../../infrastructure/flags/flags.module';
import { RpcModule } from '../../transport/rpc/rpc.module';
import { AuthModule } from './auth.module';
import { OAuthConfiguredGuard } from './guards/oauth-configured.guard';
import { GoogleStrategy } from './strategies/google.strategy';
import { GithubStrategy } from './strategies/github.strategy';
import { AuthController } from './controllers/auth.controller';
import { JwksController } from './controllers/jwks.controller';
import { AuthRpcController } from './controllers/auth.rpc.controller';

/** REST /api/auth/* (incl. the OAuth redirects) and the public AuthService RPC. */
@Module({
  imports: [
    AuthModule,
    FlagsModule.forRoot(),
    PassportModule,
    RpcModule.forRoot(),
  ],
  controllers: [AuthController, JwksController],
  providers: [
    GoogleStrategy,
    GithubStrategy,
    OAuthConfiguredGuard,
    AuthRpcController,
  ],
})
export class AuthApiModule {}
