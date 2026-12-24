#!/usr/bin/env bash
# Tests promote.sh against a repository of its own, and wait-for-argocd.sh with
# a curl that answers what it is told. Needs git, kustomize, jq and yq.
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }

git init -q --bare "$work/origin.git"
git clone -q "$work/origin.git" "$work/pipeline" 2>/dev/null
cd "$work/pipeline"

digest() { printf 'sha256:'; printf "$1%.0s" {1..64}; }
images() { # <file> <digit>
  { jq -r '.roles | keys[] | "backend-" + .' "$root/apps/backend/roles.json"; printf '%s\n' helm harbor keys; } |
    sed "s#\(.*\)#\1 ghcr.io/acme/app/\1@$(digest "$2")#" >"$work/$1"
}
checkout() { rm -rf "$work/release"; mkdir -p "$work/release/infra"; cp -R "$root/infra/k8s" "$work/release/infra/k8s"; }
promote() { "$root/.github/scripts/promote.sh" "$@" 2>"$work/err" || { cat "$work/err" >&2; return 1; }; }
# What Argo CD would apply from a commit, as JSON.
rendered() {
  rm -rf "$work/tree" && mkdir "$work/tree"
  git archive "$1" | tar -x -C "$work/tree"
  kustomize build "$work/tree/infra/k8s/overlays/$2" | yq ea -o=json '[.]'
}
# "<wave> <kind>/<name>" of what runs pods.
waves() {
  jq -r '.[] | select(.kind | IN("Deployment", "Rollout", "Job"))
    | "\(.metadata.annotations["argocd.argoproj.io/sync-wave"] // 0) \(.kind)/\(.metadata.name)"' | sort
}
tip() { git ls-remote origin "refs/heads/$1" | cut -f1; }

checkout; images one.txt 1
first=$(promote release "$work/release" prod "$work/one.txt" v1.0.0)
[[ "$(tip deploy/prod)" == "$first" ]] || fail "the first release did not create deploy/prod"
rendered "$first" prod >"$work/first.json"
grep -q "ghcr.io/acme/app/helm@$(digest 1)" "$work/first.json" || fail "the images are not pinned"
grep -q '"SERVICE_VERSION": "v1.0.0"' "$work/first.json" || fail "the version is not set"
[[ "$(git ls-tree --name-only "$first")" == infra ]] || fail "the branch holds more than Argo CD reads"
echo "ok: a release is one commit with its images pinned"

waves <"$work/first.json" >"$work/forward"
order() { sed -n "s#^\([0-9]*\) $1\$#\1#p" "$2"; }
[[ "$(order Job/backend-migrate "$work/forward")" -lt "$(order Deployment/backend-worker.* "$work/forward" | sort -n | head -1)" ]] ||
  fail "the schema comes after the code that needs it"
[[ "$(order Deployment/backend-worker.* "$work/forward" | sort -n | tail -1)" -lt "$(order Rollout/backend-public "$work/forward")" ]] ||
  fail "public would publish what no worker knows yet"
[[ "$(order Rollout/backend-public "$work/forward")" -lt "$(order Deployment/helm "$work/forward")" ]] ||
  fail "the console would call an API that is not there yet"
echo "ok: it goes schema, consumers, API, clients"

checkout; images two.txt 2
second=$(promote release "$work/release" prod "$work/two.txt" v1.1.0)
[[ "$(git rev-parse "$second^")" == "$first" ]] || fail "the history is broken"

back=$(promote back prod)
[[ "$(git log -1 --format=%s "$back")" == 'deploy: v1.0.0' ]] || fail "back is not the release before"
rendered "$back" prod >"$work/back.json"
grep -q "helm@$(digest 1)" "$work/back.json" || fail "back has other images"
waves <"$work/back.json" >"$work/backward"
grep -q Job/ "$work/backward" && fail "the way back migrates"
# Everything a release starts after something else goes before it on the way back.
while read -r wave name; do
  while read -r other_wave other; do
    ((wave > 1 && other_wave > wave)) || continue
    [[ "$(order "$other" "$work/backward")" -lt "$(order "$name" "$work/backward")" ]] ||
      fail "on the way back $other must go before $name"
  done <"$work/forward"
done <"$work/forward"
echo "ok: the way back is the other way round, without the migration"

checkout; promote release "$work/release" prod "$work/two.txt" v1.1.0 >/dev/null
checkout; promote release "$work/release" prod "$work/two.txt" v1.1.0 >/dev/null
again=$(promote back prod)
[[ "$(git log -1 --format=%s "$again")" == 'deploy: v1.0.0' ]] || fail "a release committed twice is its own way back"
echo "ok: a job run twice does not lose the way back"

# On top of v1.0.0, by hand; then a release that has to go back.
git clone -q --branch deploy/prod "$work/origin.git" "$work/hand"
(
  cd "$work/hand"
  echo '{}' >infra/k8s/base/backend/flags.json
  git -c user.name=me -c user.email=me@localhost commit -qam 'fix: a feature off'
  git push -q origin deploy/prod
)
checkout; promote release "$work/release" prod "$work/two.txt" v1.1.0 >/dev/null
kept=$(promote back prod)
[[ "$(git show "$kept:infra/k8s/base/backend/flags.json")" == '{}' ]] || fail "the way back loses what was changed by hand"
echo "ok: a feature turned off by hand stays off on the way back"

checkout
old=$(promote release "$work/release" prod "$work/one.txt" v1.0.0 --reverse)
diff <(rendered "$old" prod | waves) "$work/backward" >/dev/null || fail "an earlier release by hand goes forward"
echo "ok: an earlier release by hand goes the same way"

checkout; promote release "$work/release" staging "$work/one.txt" sha-abc >/dev/null
promote back staging >/dev/null 2>&1 && fail "there is nothing to go back to"
echo "ok: the first release has no way back, and says so"

before=$(tip deploy/prod)
sed -i.bak '/^harbor /d' "$work/one.txt"
checkout
promote release "$work/release" prod "$work/one.txt" v1.2.0 >/dev/null 2>&1 && fail "an image without a digest must stop it"
[[ "$(tip deploy/prod)" == "$before" ]] || fail "it was committed all the same"
echo "ok: an image without a digest stops it before the commit"

# ── Argo CD's answers ────────────────────────────────────────────────
mkdir "$work/bin"
cat >"$work/bin/curl" <<'STUB'
#!/usr/bin/env bash
# The next line of $ANSWERS, and the last one from then on; `down` is no answer.
line=$(head -1 "$ANSWERS")
[[ $(wc -l <"$ANSWERS") -le 1 ]] || sed -i.bak 1d "$ANSWERS"
[[ "$line" != down ]] || exit 22
echo "$line"
STUB
chmod +x "$work/bin/curl"
answer() { # <commit> <sync> <phase> <health> [<commit of the operation>]
  jq -cn --arg c "$1" --arg s "$2" --arg p "$3" --arg h "$4" --arg o "${5:-$1}" '{status: {sync: {revision: $c, status: $s},
    health: {status: $h}, operationState: {phase: $p, message: "why", syncResult: {revision: $o}}}}'
}
wait_for() {
  PATH="$work/bin:$PATH" ANSWERS="$work/answers" ARGOCD_SERVER=https://argocd ARGOCD_AUTH_TOKEN=t \
    ARGOCD_POLL=0.1 ARGOCD_TIMEOUT=2 "$root/.github/scripts/wait-for-argocd.sh" tropis-prod new >"$work/waited" 2>&1
}
{ answer old Synced Succeeded Healthy; echo down; answer new OutOfSync Running Progressing; answer new Synced Succeeded Healthy; } >"$work/answers"
wait_for || fail "a release that is out: $(cat "$work/waited")"
[[ $(wc -l <"$work/answers") -eq 1 ]] || fail "it did not wait for this commit"
answer new Synced Succeeded Healthy old >"$work/answers"
wait_for || fail "a commit that changes nothing is out at once"
answer new OutOfSync Failed Degraded >"$work/answers"
wait_for && fail "a failed sync must fail"
grep -q 'failed: why' "$work/waited" || fail "it does not say why"
answer new OutOfSync Failed Healthy old >"$work/answers"
wait_for && fail "the failure of another commit is not success"
grep -q 'not rolled out in time' "$work/waited" || fail "the failure of another commit counts"
echo "ok: it waits for this commit, and fails when its sync does"
