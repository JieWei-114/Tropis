import {
  loadVaultSecretsIntoEnv,
  type VaultClientFactory,
} from '../adapters/vault/vault-env-loader';

function fakeVault(secrets: Record<string, unknown>) {
  const calls: { endpoint: string; token?: string }[] = [];
  const reads: string[] = [];
  const factory: VaultClientFactory = (options) => {
    calls.push(options);
    return {
      read: (path: string) => {
        reads.push(path);
        return Promise.resolve({ data: { data: secrets } });
      },
      write: () => Promise.resolve({ auth: { client_token: 'app-token' } }),
    };
  };
  return { factory, calls, reads };
}

describe('loadVaultSecretsIntoEnv', () => {
  it('supplies keys the environment does not set, and never overrides it', async () => {
    const env: NodeJS.ProcessEnv = {
      SECRETS_ADAPTER: 'vault',
      VAULT_ADDR: 'http://vault:8200',
      VAULT_TOKEN: 'root',
      API_KEY_SEAL_KEY: '{"from":"env"}',
      EMPTY: '',
    };
    const vault = fakeVault({
      JWT_PRIVATE_KEY: 'from-vault',
      API_KEY_SEAL_KEY: '{"from":"vault"}',
      EMPTY: 'filled',
    });

    await expect(loadVaultSecretsIntoEnv(env, vault.factory)).resolves.toBe(2);

    expect(env.JWT_PRIVATE_KEY).toBe('from-vault');
    expect(env.API_KEY_SEAL_KEY).toBe('{"from":"env"}');
    expect(env.EMPTY).toBe('filled');
    expect(vault.reads).toEqual(['secret/data/tropis']);
  });

  it('logs in with AppRole when a role id and secret id are set', async () => {
    const env: NodeJS.ProcessEnv = {
      SECRETS_ADAPTER: 'vault',
      VAULT_ADDR: 'http://vault:8200',
      VAULT_ROLE_ID: 'r',
      VAULT_SECRET_ID: 's',
      VAULT_SECRET_PATH: 'secret/data/other',
    };
    const vault = fakeVault({ JWT_PRIVATE_KEY: 'x' });

    await loadVaultSecretsIntoEnv(env, vault.factory);

    expect(vault.calls.at(-1)).toEqual({
      endpoint: 'http://vault:8200',
      token: 'app-token',
    });
    expect(vault.reads).toEqual(['secret/data/other']);
  });

  it('does nothing by default, without VAULT_ADDR or with SECRETS_ADAPTER=env', async () => {
    const vault = fakeVault({ JWT_PRIVATE_KEY: 'x' });
    await expect(
      loadVaultSecretsIntoEnv(
        { VAULT_ADDR: 'http://v', VAULT_TOKEN: 't' },
        vault.factory,
      ),
    ).resolves.toBe(0);
    await expect(
      loadVaultSecretsIntoEnv({ SECRETS_ADAPTER: 'vault' }, vault.factory),
    ).resolves.toBe(0);
    await expect(
      loadVaultSecretsIntoEnv(
        { SECRETS_ADAPTER: 'env', VAULT_ADDR: 'http://v', VAULT_TOKEN: 't' },
        vault.factory,
      ),
    ).resolves.toBe(0);
    expect(vault.calls).toEqual([]);
  });

  it('refuses to boot in production when the vault adapter has no VAULT_ADDR', async () => {
    const vault = fakeVault({ JWT_PRIVATE_KEY: 'x' });
    await expect(
      loadVaultSecretsIntoEnv(
        { NODE_ENV: 'production', SECRETS_ADAPTER: 'vault' },
        vault.factory,
      ),
    ).rejects.toThrow(/VAULT_ADDR is not set/);
    await expect(
      loadVaultSecretsIntoEnv(
        { NODE_ENV: 'production', SECRETS_ADAPTER: 'env' },
        vault.factory,
      ),
    ).resolves.toBe(0);
  });

  it('falls back to the environment when Vault is unreachable', async () => {
    const env: NodeJS.ProcessEnv = {
      SECRETS_ADAPTER: 'vault',
      VAULT_ADDR: 'http://v',
      VAULT_TOKEN: 't',
    };
    const factory: VaultClientFactory = () => ({
      read: () => Promise.reject(new Error('ECONNREFUSED')),
      write: () => Promise.reject(new Error('ECONNREFUSED')),
    });
    await expect(loadVaultSecretsIntoEnv(env, factory)).resolves.toBe(0);
    expect(env.JWT_PRIVATE_KEY).toBeUndefined();
  });

  // Reproduces the gap: production had two paths for every static secret,
  // ESO and this KV merge, and the merge needed an AppRole secret-id nothing
  // in the cluster provides.
  it('never reads Vault KV in production: static secrets come from ESO', async () => {
    const vault = fakeVault({ JWT_PRIVATE_KEY: 'from-vault' });
    const env: NodeJS.ProcessEnv = {
      NODE_ENV: 'production',
      SECRETS_ADAPTER: 'vault',
      VAULT_ADDR: 'http://v',
      VAULT_TOKEN: 't',
    };
    await expect(loadVaultSecretsIntoEnv(env, vault.factory)).resolves.toBe(0);
    expect(vault.calls).toEqual([]);
    expect(env.JWT_PRIVATE_KEY).toBeUndefined();
  });
});
