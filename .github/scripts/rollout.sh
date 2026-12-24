#!/usr/bin/env bash
# Applies a Kustomize overlay in its rollout order and waits for each step:
# the objects of one `argocd.argoproj.io/sync-wave` (what each wave holds:
# infra/k8s/base/kustomization.yaml), then their Deployments and
# StatefulSets, then the next wave. `kubectl apply -k` starts every role at once; here a release that
# cannot start stops at its first role and the others are never touched.
#
#   rollout.sh <overlay dir>             a release
#   rollout.sh <overlay dir> --reverse   back to an earlier release: wave 0
#                                        (its config) first, then the highest
#                                        wave down, so no new publisher
#                                        outlives the consumers that know it;
#                                        without its Jobs, since a migration
#                                        only adds and the old release runs on
#                                        the new schema
#
# A Job is run again, whatever is left of the last one, and waited for.
#
# A role that runs in an Argo Rollout (components/canary) is waited for until
# its canary has passed; one that failed has gone back by then, and fails here.
#
# Needs kubectl, jq and yq (mikefarah). ROLLOUT_TIMEOUT: for each of them;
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

if [[ "$reverse" == "--reverse" ]]; then
  objects=$(jq -c 'map(select(.kind != "Job"))' <<<"$objects")
fi

# `kubectl wait` watches one condition, and would sit out its timeout on a Job
# that has failed.
wait_for_job() { # <namespace> <name>
  local ended deadline=$((SECONDS + ${JOB_TIMEOUT:-1900}))
  while ((SECONDS < deadline)); do
    ended=$(kubectl -n "$1" get "job/$2" -o json |
      jq -r '[.status.conditions[]? | select(.status == "True" and (.type == "Complete" or .type == "Failed")) | .type] | first // ""')
    case "$ended" in
      Complete) echo "job $2 is done"; return ;;
      Failed)
        kubectl -n "$1" logs "job/$2" --tail=50 >&2 || true
        echo "job $2 failed" >&2
        return 1 ;;
    esac
    sleep "${JOB_POLL:-3}"
  done
  echo "job $2 did not end in time" >&2
  return 1
}

for wave in $waves; do
  items=$(jq -c --argjson wave "$wave" 'map(select(.wave == $wave) | del(.wave))' <<<"$objects")
  echo "── wave $wave: $(jq -r 'map(.kind + "/" + .metadata.name) | join(" ")' <<<"$items")"
  jobs=$(jq -r '.[] | select(.kind == "Job") | .metadata.namespace + " " + .metadata.name' <<<"$items")
  while read -r namespace name; do
    [[ -n "$name" ]] || continue
    kubectl -n "$namespace" delete job "$name" --ignore-not-found </dev/null
  done <<<"$jobs"
  jq '{apiVersion: "v1", kind: "List", items: .}' <<<"$items" | kubectl apply -f -
  while read -r namespace name; do
    [[ -n "$name" ]] || continue
    wait_for_job "$namespace" "$name" </dev/null
  done <<<"$jobs"
  workloads=$(jq -r '.[] | select(.kind == "Deployment" or .kind == "StatefulSet")
    | .metadata.namespace + " " + (.kind | ascii_downcase) + "/" + .metadata.name' <<<"$items")
  while read -r namespace name; do
    [[ -n "$name" ]] || continue
    kubectl -n "$namespace" rollout status "$name" --timeout="$timeout" </dev/null
  done <<<"$workloads"
  canaries=$(jq -r '.[] | select(.kind == "Rollout") | .metadata.namespace + " " + .metadata.name' <<<"$items")
  while read -r namespace name; do
    [[ -n "$name" ]] || continue
    wait_for_canary "$namespace" "$name" </dev/null
  done <<<"$canaries"
done

# Every release names its generated ConfigMaps anew (a hash of their content)
# and apply deletes none. Those that a kept ReplicaSet names stay, for `kubectl
# rollout undo`; the rest go. A failure here is no failed release.
prune_configs() { # <namespace>
  local generated used unused
  generated=$(jq -c --arg namespace "$1" 'map(select(.kind == "ConfigMap" and .metadata.namespace == $namespace)
    | .metadata.name | select(test("-[a-z0-9]{10}$")) | .[:-11])' <<<"$objects")
  used=$(kubectl -n "$1" get replicasets,cronjobs,jobs,pods -o json |
    jq -c '[.. | objects | .configMapRef, .configMapKeyRef, .configMap | objects | .name] | unique') || return
  unused=$(kubectl -n "$1" get configmaps -o json |
    jq -r --argjson generated "$generated" --argjson used "$used" '.items[].metadata.name
      | select(test("-[a-z0-9]{10}$") and (.[:-11] | IN($generated[])) and (IN($used[]) | not))') || return
  # shellcheck disable=SC2086 # several names
  [[ -z "$unused" ]] || kubectl -n "$1" delete configmap $unused
}
for namespace in $(jq -r 'map(select(.kind == "ConfigMap") | .metadata.namespace) | unique | .[]' <<<"$objects"); do
  prune_configs "$namespace" || echo "old ConfigMaps of $namespace were not deleted" >&2
done
