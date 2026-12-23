import { DynamicModule, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LocalKeyedHmac } from './adapters/local/local-keyed-hmac.adapter';
import { LocalTokenSigner } from './adapters/local/local-tokens.adapter';
import { nativeKeys } from './keys-adapter';
import { KEYED_HMAC, type KeyedHmacPort } from './keyed-hmac.port';
import { TOKEN_SIGNER, type TokenSignerPort } from './token.port';

/**
 * Provides what issues sessions: TOKEN_SIGNER (the private key) and
 * KEYED_HMAC (adapter: KEYS_ADAPTER, keys-adapter.ts). Its own module so a role that only verifies tokens neither
 * loads nor needs either key (`token-issuer-only-where-people-sign-in`).
 */
@Module({})
export class TokenSignerModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (TokenSignerModule.root ??= {
      module: TokenSignerModule,
      providers: [
        {
          provide: TOKEN_SIGNER,
          inject: [ConfigService],
          useFactory: (config: ConfigService): TokenSignerPort =>
            nativeKeys(config)?.tokens ??
            new LocalTokenSigner(config.getOrThrow<string>('JWT_PRIVATE_KEY')),
        },
        {
          provide: KEYED_HMAC,
          inject: [ConfigService],
          useFactory: (config: ConfigService): KeyedHmacPort =>
            nativeKeys(config)?.hmac ??
            new LocalKeyedHmac(
              config.getOrThrow<string>('AUTH_HMAC_KEY'),
              config.get<string>('AUTH_HMAC_KEY_PREVIOUS') || undefined,
            ),
        },
      ],
      exports: [TOKEN_SIGNER, KEYED_HMAC],
    });
  }
}
