#!/usr/bin/env bash
# Waits until Argo CD has rolled a commit out: synced, every wave up, all of it
# healthy (a canary has then passed). Fails as soon as the sync does.
#
#   wait-for-argocd.sh <application> <commit>
#
# ARGOCD_SERVER: https://…, ARGOCD_AUTH_TOKEN: of the project role `ci`
# (infra/argocd/project.yaml), which may only look. ARGOCD_TIMEOUT: seconds;
# a migration (30 minutes at most) and the canary's 12 have to fit.
set -euo pipefail

app="$1"
commit="$2"
[[ -n "${ARGOCD_SERVER:-}" && -n "${ARGOCD_AUTH_TOKEN:-}" ]] ||
  { echo "ARGOCD_SERVER and ARGOCD_AUTH_TOKEN are not set on this environment" >&2; exit 1; }
deadline=$((SECONDS + ${ARGOCD_TIMEOUT:-3300}))
shown=''

while ((SECONDS < deadline)); do
  # `refresh` has it read the branch now and not at its next look in 3 minutes.
  # A server that does not answer is asked again.
  answer=$(curl -fsS --max-time 30 -H @<(printf 'Authorization: Bearer %s' "$ARGOCD_AUTH_TOKEN") \
    "$ARGOCD_SERVER/api/v1/applications/$app?refresh=normal") || answer='{}'
  # The operation shown is the last one, of an earlier commit at first. And one
  # that changes no object starts none: then `Synced` at this commit is enough.
  state=$(jq -r --arg commit "$commit" '
    (.status // {}) as $s | ($s.operationState // {}) as $op
    | (($op.syncResult.revision // $op.operation.sync.revision) == $commit) as $ours
    | if $ours and ($op.phase == "Failed" or $op.phase == "Error") then "failed: \($op.message)"
      elif $s.sync.revision == $commit and $s.sync.status == "Synced" and $op.phase != "Running" and $s.health.status == "Healthy" then "done"
      elif $ours then "\($op.phase), \($s.health.status): \($op.message // "")"
      else "not started" end' <<<"$answer")
  [[ "$state" == "$shown" ]] || echo "$app: $state"
  shown="$state"
  case "$state" in
    done) exit 0 ;;
    failed*)
      # Which objects, and why.
      jq -r '.status.operationState.syncResult.resources[]?
        | select(.status == "SyncFailed" or .hookPhase == "Failed" or .hookPhase == "Error")
        | "  \(.kind)/\(.name): \(.message)"' <<<"$answer" >&2
      exit 1 ;;
  esac
  sleep "${ARGOCD_POLL:-10}"
done
echo "$app: $commit is not rolled out in time" >&2
exit 1
