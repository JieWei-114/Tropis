#!/usr/bin/env bash
# Lists the charts of Chart.yaml that have a newer version, one line each;
# nothing when all are the newest. Fails when a chart could not be looked up,
# so silence never means that nobody looked. Needs helm:
#   docker run --rm --entrypoint bash -v "$PWD/infra:/infra:ro" \
#     alpine/helm:3.16.4 /infra/k8s/monitoring/outdated.sh
#
# Asked by exact name: Dependabot searches by a part of it, and takes
# prometheus-operator-crds for a newer prometheus.
set -euo pipefail
cd "$(dirname "$0")"

failed=0
while read -r name version repository; do
  if newest=$(helm show chart "$name" --repo "$repository" | awk '$1 == "version:" && /^version/ { gsub(/["\047]/, "", $2); print $2 }') &&
    [[ -n "$newest" ]]; then
    [[ "$newest" == "$version" ]] || echo "- $name: $version → $newest"
  else
    echo "$name could not be looked up at $repository" >&2
    failed=1
  fi
done < <(awk '
  $2 == "name:" { name = $3 }
  $1 == "version:" { version = $2 }
  $1 == "repository:" { print name, version, $2 }' Chart.yaml)
exit "$failed"
