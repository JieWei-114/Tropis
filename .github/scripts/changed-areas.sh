#!/usr/bin/env bash
# Which parts of CI a change needs: reads the changed paths, one per line, and
# prints `<area>=true|false` for every area (ci.yml passes them to
# $GITHUB_OUTPUT). A path nobody listed needs everything, so a new directory is
# tested in full until someone says otherwise.
set -euo pipefail

areas="backend contracts helm harbor rust flink infra data deploy"
needed=" "

while IFS= read -r path; do
  case "$path" in
    # check-overlays.mjs reads the pool sizes, rollout.test.sh the roles.
    apps/backend/roles.json | apps/backend/src/config/env/*) add="backend contracts deploy infra" ;;
    apps/backend/*) add="backend contracts deploy" ;;
    apps/frontend/helm/*) add="helm deploy" ;;
    apps/frontend/harbor/*) add="harbor deploy" ;;
    apps/desktop/*) add="rust" ;;
    # The backend's integration tests run against the keys service.
    services/rust/* | Cargo.toml | Cargo.lock | deny.toml) add="rust backend deploy" ;;
    services/flink/*) add="flink data infra" ;; # its manifests, its image
    data/*) add="flink infra data" ;; # OutboxRowsTest reads data/debezium
    # Backend tests read the manifests and the monitoring rules.
    infra/*) add="infra backend deploy" ;;
    docs/runbooks.md) add="infra" ;; # check-runbooks.mjs
    docs/api/*) add="contracts" ;; # generated from the protos
    # Only read by people; the checks that always run cover them.
    docs/* | load/* | .claude/* | LICENSE) add="" ;;
    */*) add="$areas" ;;
    *.md) add="" ;;
    *) add="$areas" ;;
  esac
  needed+="$add "
done

for area in $areas; do
  if [[ "$needed" == *" $area "* ]]; then echo "$area=true"; else echo "$area=false"; fi
done
