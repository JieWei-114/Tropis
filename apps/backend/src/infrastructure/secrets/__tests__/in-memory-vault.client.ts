import type { VaultFactory } from '../adapters/vault/vault-secrets.adapter';

type VaultClient = ReturnType<VaultFactory>;

function notFound(path: string): Error {
  return Object.assign(new Error(`Status 404: ${path}`), {
    response: { statusCode: 404 },
  });
}

/**
 * A Vault factory over an in-memory KV v2 store, enough of node-vault for the
 * SecretsPort conformance suite. No database engine is mounted.
 */
export function inMemoryVault(options: {
  kv: Record<string, Record<string, string>>;
}): VaultFactory {
  const client: VaultClient = {
    health: () => Promise.resolve({ initialized: true, sealed: false }),
    read: (path) => {
      const data = options.kv[path];
      return data
        ? Promise.resolve({ data: { data } })
        : Promise.reject(notFound(path));
    },
    write: (path) => Promise.reject(notFound(path)),
    token: {
      renewSelf: () => Promise.resolve({ auth: { lease_duration: 3600 } }),
    },
  };
  return () => client;
}
