#!/usr/bin/env bash
# Checks and tests the authorization policy, then compiles it to the
# WebAssembly module the backend evaluates (make policy). The module is
# committed as a base64 TypeScript constant, so the bundler, jest and the
# image need no extra file; CI runs this and fails when the result differs.
set -euo pipefail
cd "$(dirname "$0")"

image=$(sed -n 's/^FROM //p' Dockerfile)
out=../src/infrastructure/policy/adapters/opa-wasm/authz.wasm.ts
opa() { docker run --rm -i -v "$PWD:/policy:ro" -w /policy "$image" "$@"; }

opa check --strict .
opa test .

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# Named entrypoints: the module can answer these two questions only.
opa build --target wasm --entrypoint authz/decision --entrypoint authz/permissions --output /dev/stdout authz.rego >"$work/bundle.tar.gz"
tar -xzf "$work/bundle.tar.gz" -C "$work" 2>/dev/null

{
  echo '// Generated from policy/authz.rego by policy/build.sh (make policy). Do not edit.'
  echo "export const AUTHZ_WASM_BASE64 ="
  echo "  '$(base64 <"$work/policy.wasm" | tr -d '\n')';"
} >"$out"
echo "compiled $(wc -c <"$work/policy.wasm" | tr -d ' ') bytes into ${out#../}"
