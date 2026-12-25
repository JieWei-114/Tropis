#!/usr/bin/env bash
# Puts a release on the branch Argo CD syncs an environment from
# (`deploy/<env>`, infra/argocd). One commit per release: its infra/k8s with
# every image pinned. Nothing here talks to a cluster.
#
#   promote.sh release <checkout of it> <staging|prod> images.txt <version> [--reverse]
#   promote.sh back <staging|prod>
#
# `back` puts the release before the last one there again. `--reverse` (and
# `back`) turn the rollout order round: components/rollback says why.
#
# Prints the commit. Runs in a clone whose `origin` it may push to. Needs git
# and kustomize.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
mode="$1"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

case "$mode" in
  release) tree="$2" env="$3" images="$4" version="$5" message="deploy: $5" reverse="${6:-}" ;;
  back) env="$2" reverse=--reverse ;;
  *) sed -n '2,17s/^# \{0,1\}//p' "$0" >&2; exit 2 ;;
esac
branch="deploy/$env"

# No branch yet: the first release creates it.
last=''
if git ls-remote --exit-code --heads origin "$branch" >/dev/null; then
  git fetch -q origin "$branch"
  last=$(git rev-parse FETCH_HEAD)
fi

if [[ "$mode" == back ]]; then
  [[ -n "$last" ]] || { echo "$branch does not exist" >&2; exit 1; }
  # Not simply the parent: a job that was run twice committed its release twice.
  # What somebody changed by hand after a release (a feature turned off) stays.
  release=$(git log --grep='^deploy: ' -1 --format=%s "$last")
  before=$(git log --format='%H %s' "$last" | awk -v release="$release" '
    { commit = $1; sub(/^[^ ]+ /, "") }
    $0 == release { seen = 1; next }
    seen && !found++ { print commit " " $0 }')
  [[ -n "$before" ]] || { echo "$branch holds no release before ${release#deploy: }: fix it by hand" >&2; exit 1; }
  message="${before#* }"
  tree="$work/before"
  mkdir "$tree"
  git archive "${before%% *}" | tar -x -C "$tree"
fi

overlay="$tree/infra/k8s/overlays/$env"
if [[ "$mode" == release ]]; then
  "$here/pin-images.sh" "$overlay" "$images" >&2
  # `tropis` is the ConfigMap's namespace in both overlays' own files; staging
  # renames it as it renders.
  (cd "$overlay" && kustomize edit set configmap backend-config --namespace tropis \
    --from-literal="SERVICE_VERSION=$version")
fi
if [[ "$reverse" == --reverse ]]; then
  # This checkout's: the release may be older than the component.
  rm -rf "$tree/infra/k8s/components/rollback"
  cp -R "$here/../../infra/k8s/components/rollback" "$tree/infra/k8s/components/"
  (cd "$overlay" && kustomize edit add component ../../components/rollback 2>/dev/null)
fi
# What does not render, Argo CD would only report after the commit.
kustomize build "$overlay" >/dev/null

# Only what Argo CD reads, so a commit's diff is what changes in the cluster
# (and holds no workflow file, which the workflow's token may not push).
export GIT_INDEX_FILE="$work/index"
git_dir=$(git rev-parse --absolute-git-dir)
(cd "$tree" && git --git-dir="$git_dir" --work-tree=. add --force infra/k8s)
commit=$(git -c user.name='github-actions[bot]' -c user.email='github-actions[bot]@users.noreply.github.com' \
  commit-tree "$(git write-tree)" ${last:+-p "$last"} -m "$message")
git push -q origin "$commit:refs/heads/$branch"
echo "$commit"
