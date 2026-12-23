/**
 * Secret values committed to this repository as development placeholders:
 * `apps/backend/.env.example`, `infra/k8s/overlays/dev/secret.yaml`,
 * `infra/k8s/overlays/local-kind/secret.yaml`, `infra/vault/init.sh` and the
 * Compose defaults (OPA, the signing service). Anyone who can read the
 * repository knows them, so a JWT signed with one is a forged admin token. With NODE_ENV=production the
 * backend refuses to start on any of them (JWT_SECRET, OPA_TOKEN,
 * SERVICE_TOKEN, LOG_HASH_KEY, a secret inside API_KEYS) unless the deployment declares
 * itself a throwaway dev cluster with ALLOW_DEV_SECRETS=true (only the dev
 * and local-kind overlays set it). `dev-secrets.spec.ts` fails when a file
 * above commits a value missing from this list.
 */
export const DEV_SECRETS = {
  JWT_SECRET: [
    'change_me_in_production_min_32_chars_long',
    'dev-only-secret-change-in-production-32ch',
    'dev-jwt-secret-change-in-production',
  ],
  OPA_TOKEN: ['tropis-dev-opa-token'],
  SERVICE_TOKEN: ['dev-only-service-token-change-me-32chars'],
  LOG_HASH_KEY: ['dev-only-log-hash-key-change-me-32chars'],
  /** Values of `secret` inside the API_KEYS map (the dev key, the example). */
  API_KEYS: [
    'dev-only-signing-secret-change-me-32chars',
    'a-long-random-secret-at-least-32-chars',
  ],
} as const satisfies Record<string, readonly string[]>;
