import { DynamicModule, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LocalDataKeys } from './adapters/local/local-data-keys.adapter';
import { DATA_KEYS, type DataKeysPort } from './data-keys.port';
import { nativeKeys } from './keys-adapter';

/**
 * Provides DATA_KEYS (adapter: KEYS_ADAPTER, keys-adapter.ts). For the admin
 * role: it holds the seal key, or the keys service token that may open one.
 */
@Module({})
export class DataKeysModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (DataKeysModule.root ??= {
      module: DataKeysModule,
      providers: [
        {
          provide: DATA_KEYS,
          inject: [ConfigService],
          useFactory: (config: ConfigService): DataKeysPort =>
            nativeKeys(config)?.dataKeys ??
            new LocalDataKeys(
              config.getOrThrow<string>('API_KEY_SEAL_KEY'),
              config.get<string>('API_KEY_SEAL_KEY_PREVIOUS'),
            ),
        },
      ],
      exports: [DATA_KEYS],
    });
  }
}
