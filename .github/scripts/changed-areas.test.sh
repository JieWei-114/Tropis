#!/usr/bin/env bash
# Tests changed-areas.sh: too little run is a bug that reaches master.
set -euo pipefail
script="$(dirname "$0")/changed-areas.sh"

expect() { # <the areas, in the script's order> <changed path>...
  local got
  got=$(printf '%s\n' "${@:2}" | "$script" | sed -n 's/=true$//p' | paste -sd ' ' -)
  [[ "$got" == "$1" ]] || { echo "FAIL ${*:2}: runs \"$got\", expected \"$1\"" >&2; exit 1; }
}
all="backend contracts helm harbor rust flink infra data deploy"

expect "" docs/deployment.md README.md
expect "infra" docs/runbooks.md
expect "contracts" docs/api/partner-api.swagger.yaml
expect "helm deploy" docs/deployment.md apps/frontend/helm/src/main.tsx
expect "backend contracts harbor deploy" apps/backend/src/a.ts apps/frontend/harbor/app/page.tsx
expect "backend infra deploy" infra/k8s/base/kustomization.yaml
expect "flink infra data" data/trino/k8s.yaml
expect "flink infra data" services/flink/pom.xml
expect "backend contracts infra deploy" apps/backend/src/config/env/domain.env.ts
expect "backend contracts infra deploy" apps/backend/roles.json
expect "backend rust deploy" services/rust/keys/src/main.rs
expect "rust" apps/desktop/src-tauri/tauri.conf.json
expect "$all" packages/shared/src/index.ts
expect "$all" proto/user/user.proto
expect "$all" pnpm-lock.yaml
expect "$all" a-new-directory/README.md
expect "$all" .github/workflows/ci.yml
echo "ok: each change runs what it needs"
