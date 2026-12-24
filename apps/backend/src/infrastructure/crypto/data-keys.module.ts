import { DynamicModule, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LocalDataKeys } from './adapters/local/local-data-keys.adapter';
import { DATA_KEYS, USER_DATA_KEYS, type DataKeysPort } from './data-keys.port';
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

/** Provides USER_DATA_KEYS, for every role that reads users. */
@Module({})
export class UserDataKeysModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (UserDataKeysModule.root ??= {
      module: UserDataKeysModule,
      providers: [
        {
          provide: USER_DATA_KEYS,
          inject: [ConfigService],
          useFactory: userDataKeys,
        },
      ],
      exports: [USER_DATA_KEYS],
    });
  }
}

/**
 * The adapter the configuration names, made at the first use: the realtime
 * role loads the user unit to check sessions, reads nobody's data, and is
 * given no key.
 */
export function userDataKeys(config: ConfigService): DataKeysPort {
  let made: DataKeysPort | undefined;
  const keys = () => (made ??= configured(config));
  return {
    create: (owner) => keys().create(owner),
    open: (owner, wrapped) => keys().open(owner, wrapped),
  };
}

function configured(config: ConfigService): DataKeysPort {
  return (
    nativeKeys(config)?.userDataKeys ??
    new LocalDataKeys(
      config.getOrThrow<string>('USER_DATA_KEY'),
      config.get<string>('USER_DATA_KEY_PREVIOUS'),
      'USER_DATA_KEY',
    )
  );
}
