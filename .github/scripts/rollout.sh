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
# A role that runs in an Argo Rollout (components/canary) is waited for until
# its canary has passed; one that failed has gone back by then, and fails here.
#
# Needs kubectl, jq and yq (mikefarah). ROLLOUT_TIMEOUT: per Deployment;
# CANARY_TIMEOUT: seconds per Rollout, whose steps alone take 12 minutes.
set -euo pipefail

overlay="$1"
reverse="${2:-}"
timeout="${ROLLOUT_TIMEOUT:-180s}"
canary_timeout="${CANARY_TIMEOUT:-1500}"

# Healthy and Degraded only count once the controller has seen this release:
# until then the Rollout still reports how the last one ended.
wait_for_canary() { # <namespace> <name>
  local wanted rollout phase deadline=$((SECONDS + canary_timeout))
  wanted=$(kubectl -n "$1" get "deployment/$2" -o jsonpath='{.metadata.generation}')
  while ((SECONDS < deadline)); do
    rollout=$(kubectl -n "$1" get "rollouts.argoproj.io/$2" -o json)
    phase=$(jq -r --arg wanted "$wanted" '
      if .status.workloadObservedGeneration == $wanted and .status.observedGeneration == (.metadata.generation | tostring)
      then .status.phase else "Unseen" end' <<<"$rollout")
    case "$phase" in
      Healthy) echo "rollout $2: all pods are the new release"; return ;;
      Degraded)
        echo "rollout $2: $(jq -r .status.message <<<"$rollout")" >&2
        return 1 ;;
    esac
    sleep "${CANARY_POLL:-10}"
  done
  echo "rollout $2: not finished after ${canary_timeout}s (${phase:-unknown})" >&2
  return 1
}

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
  canaries=$(jq -r '.[] | select(.kind == "Rollout") | .metadata.namespace + " " + .metadata.name' <<<"$items")
  while read -r namespace name; do
    [[ -n "$name" ]] || continue
    wait_for_canary "$namespace" "$name" </dev/null
  done <<<"$canaries"
done
