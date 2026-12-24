# Tropis application policy — read-only access to app secrets. The only copy:
# init.sh applies this file (`vault policy write tropis-app policy.hcl`).
#
# In a cluster, External Secrets Operator reads secret/tropis with this
# policy through Vault's Kubernetes auth method, as the `vault-eso` service
# account of infra/k8s/components/external-secrets (no static token):
#
#   vault auth enable kubernetes
#   vault write auth/kubernetes/config kubernetes_host=https://<api-server>
#   vault write auth/kubernetes/role/tropis-eso \
#     bound_service_account_names=vault-eso \
#     bound_service_account_namespaces=tropis \
#     policies=tropis-app \
#     ttl=15m
#
# The data platform the same: path secret/tropis-data, role tropis-data-eso bound
# to namespace tropis-data, and a policy that reads that path alone.
#
# Staging gets its own path, policy and role (secret/tropis-staging,
# role tropis-staging-eso bound to namespace tropis-staging), so it can never
# read production's secrets.

path "secret/data/tropis" {
  capabilities = ["read"]
}

path "secret/data/tropis/*" {
  capabilities = ["read"]
}

# When each key was last changed (custom metadata), for the job secret-age.
path "secret/metadata/tropis" {
  capabilities = ["read"]
}

# Transit encryption + dynamic DB credentials — both used by
# apps/backend/src/infrastructure/secrets/adapters/vault/vault-secrets.adapter.ts.
path "transit/encrypt/user-data" {
  capabilities = ["update"]
}

path "transit/decrypt/user-data" {
  capabilities = ["update"]
}

path "database/creds/tropis-app" {
  capabilities = ["read"]
}

path "auth/token/renew-self" {
  capabilities = ["update"]
}

path "auth/token/lookup-self" {
  capabilities = ["read"]
}
