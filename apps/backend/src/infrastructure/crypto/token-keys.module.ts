import { DynamicModule, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  LocalTokenKeys,
  verificationKeys,
} from './adapters/local/local-tokens.adapter';
import { keysAreNative } from './keys-adapter';
import { TOKEN_KEYS, type TokenKeysPort } from './token.port';

/** Provides TOKEN_KEYS: verifying access tokens, for any role that does. */
@Module({})
export class TokenKeysModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (TokenKeysModule.root ??= {
      module: TokenKeysModule,
      providers: [
        {
          provide: TOKEN_KEYS,
          inject: [ConfigService],
          useFactory: (config: ConfigService): TokenKeysPort =>
            new LocalTokenKeys(
              verificationKeys(
                // With the keys service, this process has no private key to
                // derive its public half from; JWT_PUBLIC_KEYS lists it.
                keysAreNative(config)
                  ? undefined
                  : config.get<string>('JWT_PRIVATE_KEY'),
                config.get<string>('JWT_PUBLIC_KEYS'),
              ),
            ),
        },
      ],
      exports: [TOKEN_KEYS],
    });
  }
}
