#!/usr/bin/env bash
# Applies a Kustomize overlay in its rollout order and waits for each step:
# the objects of one `argocd.argoproj.io/sync-wave` (what each wave holds:
# infra/k8s/base/kustomization.yaml), then their Deployments, then the next
# wave. `kubectl apply -k` starts every role at once; here a release that
# cannot start stops at its first role and the others are never touched.
#
#   rollout.sh <overlay dir>             a release
#   rollout.sh <overlay dir> --reverse   back to an earlier release: wave 0
#                                        (its config) first, then the highest
#                                        wave down, so no new publisher
#                                        outlives the consumers that know it
#
# Needs kubectl, jq and yq (mikefarah). ROLLOUT_TIMEOUT: per Deployment.
set -euo pipefail

overlay="$1"
reverse="${2:-}"
timeout="${ROLLOUT_TIMEOUT:-180s}"

objects=$(kubectl kustomize "$overlay" | yq ea -o=json '[.]' |
  jq -c 'map(. + {wave: ((.metadata.annotations // {})["argocd.argoproj.io/sync-wave"] // "0" | tonumber)})')

waves=$(jq -r --arg reverse "$reverse" '
  map(.wave) | unique
  | if $reverse == "--reverse" then map(select(. <= 0)) + (map(select(. > 0)) | reverse) else . end
  | .[]' <<<"$objects")

for wave in $waves; do
  items=$(jq -c --argjson wave "$wave" 'map(select(.wave == $wave) | del(.wave))' <<<"$objects")
  echo "── wave $wave: $(jq -r 'map(.kind + "/" + .metadata.name) | join(" ")' <<<"$items")"
  jq '{apiVersion: "v1", kind: "List", items: .}' <<<"$items" | kubectl apply -f -
  deployments=$(jq -r '.[] | select(.kind == "Deployment") | .metadata.namespace + " " + .metadata.name' <<<"$items")
  while read -r namespace name; do
    [[ -n "$name" ]] || continue
    kubectl -n "$namespace" rollout status "deployment/$name" --timeout="$timeout" </dev/null
  done <<<"$deployments"
done
