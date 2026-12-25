import type { ConfigService } from '@nestjs/config';
import { selectAdapter } from '../capability';
import {
  NativeKeysAdapter,
  type KeysTokens,
} from './adapters/native/native-keys.adapter';

/**
 * Who holds the private keys: `local`, this process (development, tests), or
 * `native`, the keys service (services/rust/keys), which uses them on
 * request and never hands one over.
 */
export const KEYS_ADAPTERS = ['local', 'native'] as const;

/** Whether this environment keeps the private keys in the keys service. */
export function keysAreNative(config: ConfigService): boolean {
  return (
    selectAdapter(
      'KEYS_ADAPTER',
      config.get<string>('KEYS_ADAPTER'),
      KEYS_ADAPTERS,
      'local',
    ) === 'native'
  );
}

let shared: (KeysTokens & { url: string; adapter: NativeKeysAdapter }) | null =
  null;

/**
 * The keys service client when KEYS_ADAPTER=native, else null. One selector
 * for every key, so no environment can move half of them. One connection per
 * process.
 */
export function nativeKeys(config: ConfigService): NativeKeysAdapter | null {
  if (!keysAreNative(config)) return null;
  const url = config.getOrThrow<string>('KEYS_SERVICE_URL');
  const signIn = config.get<string>('KEYS_SERVICE_TOKEN');
  const admin = config.get<string>('KEYS_ADMIN_TOKEN');
  const data = config.get<string>('KEYS_DATA_TOKEN');
  if (
    shared?.url !== url ||
    shared.signIn !== signIn ||
    shared.admin !== admin ||
    shared.data !== data
  ) {
    const adapter = new NativeKeysAdapter(
      url,
      { signIn, admin, data },
      config.get<string>('MTLS_DIR'),
    );
    shared = { url, signIn, admin, data, adapter };
  }
  return shared.adapter;
}
