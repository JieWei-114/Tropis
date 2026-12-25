#!/usr/bin/env bash
# Applies a Kustomize overlay to a local cluster in the order Argo CD deploys
# staging and prod: the objects of one `argocd.argoproj.io/sync-wave` (what each
# holds: infra/k8s/base/kustomization.yaml), then its Jobs, Deployments and
# StatefulSets, then the next wave. `kubectl apply -k` starts every role at once; here a release
# that cannot start stops at its first role and the others are never touched.
#
#   rollout.sh <overlay dir>
#
# A Job is run again, whatever is left of the last one, and waited for.
# Needs kubectl, jq and yq (mikefarah). ROLLOUT_TIMEOUT: per Deployment.
set -euo pipefail

overlay="$1"
timeout="${ROLLOUT_TIMEOUT:-180s}"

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

objects=$(kubectl kustomize "$overlay" | yq ea -o=json '[.]' |
  jq -c 'map(. + {wave: ((.metadata.annotations // {})["argocd.argoproj.io/sync-wave"] // "0" | tonumber)})')

for wave in $(jq -r 'map(.wave) | unique | .[]' <<<"$objects"); do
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
done
