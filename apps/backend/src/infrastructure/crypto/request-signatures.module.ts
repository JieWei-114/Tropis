import { DynamicModule, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LocalRequestSignatures } from './adapters/local/local-request-signatures.adapter';
import { nativeKeys } from './keys-adapter';
import { KeysHealthIndicator } from './keys.health';
import {
  REQUEST_SIGNATURES,
  type RequestSignaturesPort,
} from './request-signatures.port';

/** Provides REQUEST_SIGNATURES (adapter: KEYS_ADAPTER, keys-adapter.ts). */
@Module({})
export class RequestSignaturesModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (RequestSignaturesModule.root ??= {
      module: RequestSignaturesModule,
      providers: [
        {
          provide: REQUEST_SIGNATURES,
          inject: [ConfigService],
          useFactory: (config: ConfigService): RequestSignaturesPort =>
            nativeKeys(config)?.signatures ??
            new LocalRequestSignatures(
              config.getOrThrow<string>('API_KEY_SEAL_KEY'),
              config.get<string>('API_KEY_SEAL_KEY_PREVIOUS'),
            ),
        },
        KeysHealthIndicator,
      ],
      exports: [REQUEST_SIGNATURES, KeysHealthIndicator],
    });
  }
}
