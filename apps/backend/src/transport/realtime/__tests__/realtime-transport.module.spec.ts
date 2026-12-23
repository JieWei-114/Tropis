// The realtime adapter defaults to Redis (pub/sub on the cache connection);
// no socket is opened here.
jest.mock('ioredis', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    quit: jest.fn().mockResolvedValue('OK'),
    duplicate: jest.fn().mockReturnThis(),
    on: jest.fn(),
    defineCommand: jest.fn(),
    subscribe: jest.fn().mockResolvedValue(undefined),
    psubscribe: jest.fn().mockResolvedValue(undefined),
  })),
}));

import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { TOKEN_VERIFIER } from '../../../kernel/auth/token-verifier.port';
import { PresenceGateway } from '../gateways/presence.gateway';
import { RealtimeTransportModule } from '../realtime-transport.module';

/** Stands in for the role's global AuthModule, which provides TOKEN_VERIFIER. */
@Global()
@Module({
  providers: [{ provide: TOKEN_VERIFIER, useValue: { verify: jest.fn() } }],
  exports: [TOKEN_VERIFIER],
})
class GlobalTokenVerifierModule {}

describe('RealtimeTransportModule', () => {
  // A transport never imports a business module (D-08): the gateway's token
  // verifier comes from the global module the role loads, so the module
  // resolves with nothing but that global provider beside it. Its other
  // collaborators (rate limit, authorization, audit) are its own imports.
  it('builds its gateway from a global TOKEN_VERIFIER, importing no auth module', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          // Connection modules are imported by process.env at import (so the
          // Redis ones load, on the mock above); the adapters themselves are
          // chosen from this config: rate limit and audit storage off, the
          // policy client only constructed.
          load: [
            () => ({
              REDIS_CACHE_HOST: 'localhost',
              REDIS_CACHE_PORT: 6379,
              REDIS_STATE_HOST: 'localhost',
              REDIS_STATE_PORT: 6379,
              RATE_LIMIT_ADAPTER: 'disabled',
              RATE_LIMIT_TTL_MS: 60_000,
              RATE_LIMIT_DEFAULT: 100,
              RATE_LIMIT_AUTH: 5,
              RATE_LIMIT_REFRESH: 30,
              OLAP_ADAPTER: 'disabled',
              REALTIME_MAX_CONNECTIONS: 10,
              REALTIME_MAX_CONNECTIONS_PER_USER: 5,
            }),
          ],
        }),
        GlobalTokenVerifierModule,
        RealtimeTransportModule,
      ],
    }).compile();

    expect(moduleRef.get(PresenceGateway)).toBeInstanceOf(PresenceGateway);
    await moduleRef.close();
  });
});
