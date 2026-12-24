/**
 * Secret values committed to this repository as development placeholders:
 * `apps/backend/.env.example`, `infra/k8s/overlays/dev/secret.yaml`,
 * `infra/k8s/overlays/local-kind/secret.yaml`, `infra/vault/init.sh` and the
 * Compose defaults (the keys service). Anyone who can read the
 * repository knows them, so a JWT signed with one is a forged admin token. With NODE_ENV=production the
 * backend refuses to start on any of them unless the deployment declares
 * itself a throwaway dev cluster with ALLOW_DEV_SECRETS=true (only the dev
 * and local-kind overlays set it). `dev-secrets.spec.ts` fails when a file
 * above commits a value missing from this list.
 */
export const DEV_SECRETS = {
  JWT_PRIVATE_KEY: ['YUyULvhdpgh0OL6iZsLemUTk_aY9TTkRN8fvCJPaoJ0'],
  AUTH_HMAC_KEY: ['dev-only-auth-hmac-key-change-me-32chars'],
  SERVICE_TOKEN: ['dev-only-service-token-change-me-32chars'],
  KEYS_SERVICE_TOKEN: ['dev-only-keys-service-token-change-me'],
  KEYS_ADMIN_TOKEN: ['dev-only-keys-admin-token-change-me'],
  KEYS_DATA_TOKEN: ['dev-only-keys-data-token-change-me-32'],
  USER_DATA_KEY: ['Vq3TzR8mWc1LxYp6HsKd0NfUjB4aGe9QoXiE2tC7rZw'],
  LOG_HASH_KEY: ['dev-only-log-hash-key-change-me-32chars'],
  API_KEY_SEAL_KEY: ['NkfwXy2uB1mQ0Zr8sV5tKc3LhJpDeGiAoTnWqYx4R7E'],
} as const satisfies Record<string, readonly string[]>;
