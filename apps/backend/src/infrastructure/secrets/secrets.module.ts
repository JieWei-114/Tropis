import { DynamicModule, Module } from '@nestjs/common';
import { adapter, defineCapability } from '../capability';
import { EnvSecretsAdapter } from './adapters/env/env-secrets.adapter';
import { VaultSecretsAdapter } from './adapters/vault/vault-secrets.adapter';
import { SecretsHealthIndicator } from './secrets.health';
import {
  SECRETS,
  type SecretsAdapterName,
  type SecretsPort,
} from './secrets.port';

/**
 * Provides SECRETS (SecretsPort), adapter chosen by SECRETS_ADAPTER.
 *
 * `vault` (default) is opt-in at runtime: with VAULT_ADDR unset it logs and
 * behaves like `env` for encryption (resolves null). The KV secrets reach
 * process.env through secretsLoaded() (secrets-env.ts), which the config
 * module awaits before it validates the environment.
 */
@Module({})
export class SecretsModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (SecretsModule.root ??= defineCapability<
      SecretsPort,
      SecretsAdapterName
    >({
      module: SecretsModule,
      capability: 'secrets',
      token: SECRETS,
      selector: 'SECRETS_ADAPTER',
      fallback: 'vault',
      adapters: {
        vault: adapter({ create: (config) => new VaultSecretsAdapter(config) }),
        env: adapter({
          measured: false,
          create: () => new EnvSecretsAdapter(),
        }),
      },
      exports: [SecretsHealthIndicator],
    }));
  }
}
