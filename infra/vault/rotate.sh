#!/usr/bin/env bash
# Replaces one secret in Vault and writes down when, so that its age is known
# (infra/k8s/components/external-secrets/rotation.txt). The value comes from
# stdin: an argument would stay in the shell's history and in `ps`.
#
#   openssl rand -base64 32 | infra/vault/rotate.sh SERVICE_TOKEN
#   infra/vault/rotate.sh --date-only GOOGLE_CLIENT_SECRET            changed by other means
#   infra/vault/rotate.sh --date-only TURNSTILE_SECRET_KEY unused     the feature is off
#
# VAULT_ADDR and a login (`vault login`) that may write to VAULT_PATH, by
# default secret/tropis. What to do before and after: docs/deployment.md#rotation.
set -euo pipefail
path=${VAULT_PATH:-secret/tropis}

date_only=
if [ "${1:-}" = --date-only ]; then
  date_only=1
  shift
fi
key=${1:?usage: rotate.sh [--date-only] <KEY> [date|unused]}
when=${2:-$(date -u +%Y-%m-%d)}

if [ -z "$date_only" ]; then
  value=$(cat)
  [ -n "$value" ] || { echo "$key: nothing on stdin, nothing changed" >&2; exit 1; }
  printf '%s' "$value" | vault kv patch "$path" "$key=-" >/dev/null
fi
vault kv metadata patch -custom-metadata="$key=$when" "$path" >/dev/null
echo "$key in $path: $when"
