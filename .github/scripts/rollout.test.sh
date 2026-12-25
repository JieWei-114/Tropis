#!/usr/bin/env bash
# Tests rollout.sh and deploy-release.sh with a kubectl that only records what
# it is asked. Needs kubectl (to render), kustomize, jq and yq.
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
real_kubectl=$(command -v kubectl)
export real_kubectl work

# `kustomize` is real. `apply` records the objects, `rollout status` the name;
# the Deployment named in $FAIL never comes up, the Rollout named there goes
# back.
cat >"$work/kubectl" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  kustomize*) exec "$real_kubectl" "$@" ;;
  annotate*) echo "$*" >>"$work/log" ;;
  apply*) jq -r '.items[] | "apply " + .kind + "/" + .metadata.name' >>"$work/log" ;;
  *"rollout status"*)
    name="${5#*/}"
    echo "wait $name" >>"$work/log"
    [[ "$name" != "${FAIL:-}" ]]
    ;;
  *"get job/"*)
    name="${4#job/}"
    echo "job $name" >>"$work/log"
    type=Complete
    [[ "$name" != "${FAIL:-}" ]] || type=Failed
    jq -n --arg type "$type" '{status: {conditions: [{type: $type, status: "True"}]}}'
    ;;
  *"get deployment/"*) printf 7 ;;
  *"get replicasets,"*)
    echo '{"items": [{"spec": {"template": {"spec": {
      "containers": [{"envFrom": [{"configMapRef": {"name": "backend-config-kept000000"}}]}],
      "volumes": [{"configMap": {"name": "secret-rotation-kept000000"}}]}}}}]}'
    ;;
  *"get configmaps"*)
    jq -n '{items: ["backend-config-kept000000", "backend-config-old0000000", "secret-rotation-kept000000",
      "helm-config-old0000000", "feature-flags", "kube-root-ca.crt", "somebody-elses-old0000000"]
      | map({metadata: {name: .}})}'
    ;;
  *"delete configmap "*) echo "prune ${*:5}" >>"$work/log" ;;
  *"get rollouts.argoproj.io/"*)
    name="${4#rollouts.argoproj.io/}"
    # The first answer is still about the release before.
    if ! grep -qx "asked $name" "$work/log"; then
      echo "asked $name" >>"$work/log"
      seen=6 phase=Healthy
    else
      seen=7 phase=Healthy
      [[ "$name" != "${FAIL_CANARY:-}" ]] || phase=Degraded
      echo "canary $name $phase" >>"$work/log"
    fi
    jq -n --arg seen "$seen" --arg phase "$phase" '{metadata: {generation: 1},
      status: {observedGeneration: "1", workloadObservedGeneration: $seen, phase: $phase, message: "aborted"}}'
    ;;
esac
STUB
chmod +x "$work/kubectl"
export CANARY_POLL=0

run() {
  : >"$work/log"
  PATH="$work:$PATH" "$root/.github/scripts/rollout.sh" "${overlay:-$root/infra/k8s/overlays/prod}" "$@" >/dev/null
}
line() { grep -nxF "$1" "$work/log" | cut -d: -f1; }
before() {
  local a b
  a=$(line "$1") b=$(line "$2")
  [[ -n "$a" && -n "$b" && "$a" -lt "$b" ]] || { echo "FAIL: \"$1\" should come before \"$2\"" >&2; exit 1; }
}

run
before "apply Service/backend-svc" "apply Job/backend-migrate"
before "job backend-migrate" "apply Deployment/backend-worker-events"
before "wait backend-worker-events" "apply Deployment/backend-public"
before "canary backend-public Healthy" "apply Deployment/helm"
before "wait helm" "apply HTTPRoute/app"
echo "ok: a release goes schema, consumers, API, clients, routes"

grep -qx 'prune backend-config-old0000000 helm-config-old0000000' "$work/log" ||
  { echo "FAIL: wrong ConfigMaps deleted: $(grep '^prune' "$work/log")" >&2; exit 1; }
echo "ok: a generated ConfigMap goes once nothing names it"

# Every object the overlay renders is applied, once.
diff <(kubectl kustomize "$root/infra/k8s/overlays/prod" | yq ea -o=json '[.]' |
  jq -r '.[] | "apply " + .kind + "/" + .metadata.name' | sort) <(grep '^apply' "$work/log" | sort)
echo "ok: nothing is left out"

run --reverse
[[ -z "$(line 'apply Job/backend-migrate')" ]] || { echo "FAIL: the way back migrates" >&2; exit 1; }
before "apply Service/backend-svc" "wait backend-public"
before "wait helm" "apply Deployment/backend-public"
before "wait backend-public" "apply Deployment/backend-worker-events"
echo "ok: the way back is the other way round, its config still first"

if FAIL=backend-migrate run 2>/dev/null; then echo "FAIL: a failed migration must fail the rollout" >&2; exit 1; fi
[[ -z "$(line 'apply Deployment/backend-worker-events')" ]] || { echo "FAIL: the worker was touched" >&2; exit 1; }
echo "ok: a failed migration stops the rollout before any pod"

if FAIL=backend-worker-events run; then echo "FAIL: a role that is not up must fail the rollout" >&2; exit 1; fi
[[ -z "$(line 'apply Deployment/backend-public')" ]] || { echo "FAIL: public was touched" >&2; exit 1; }
echo "ok: a role that does not come up stops the rollout before the others"

if FAIL_CANARY=backend-public run 2>/dev/null; then echo "FAIL: a canary that went back must fail the rollout" >&2; exit 1; fi
[[ -z "$(line 'apply Deployment/helm')" ]] || { echo "FAIL: the console was updated without its API" >&2; exit 1; }
echo "ok: a canary that goes back stops it too"

# With a store of its own in the cluster: the schema job needs it up.
cp -R "$root/infra/k8s" "$work/k8s"
mkdir "$work/k8s/overlays/with-neo4j"
printf '%s\n' 'resources: [../prod]' 'components: [../../components/neo4j]' >"$work/k8s/overlays/with-neo4j/kustomization.yaml"
overlay="$work/k8s/overlays/with-neo4j" run
before "wait neo4j" "apply Job/backend-migrate"
echo "ok: a StatefulSet is waited for like a Deployment"

# A deploy pins every image of the environment and says what runs there. On a
# copy: it edits the overlay.
mkdir -p "$work/release/infra"
cp -R "$root/infra/k8s" "$work/release/infra/k8s"
digest="sha256:$(printf '0%.0s' {1..64})"
{ jq -r '.roles | keys[] | "backend-" + .' "$root/apps/backend/roles.json"; printf '%s\n' helm harbor keys; } |
  sed "s#\(.*\)#\1 ghcr.io/acme/app/\1@$digest#" >"$work/images.txt"
: >"$work/log"
PATH="$work:$PATH" "$root/.github/scripts/deploy-release.sh" "$work/release" staging "$work/images.txt" sha-abc >/dev/null
grep -qx 'annotate namespace tropis-staging tropis.dev/release=sha-abc --overwrite' "$work/log" ||
  { echo "FAIL: staging does not say what runs there" >&2; exit 1; }
rendered=$("$real_kubectl" kustomize "$work/release/infra/k8s/overlays/staging")
for wanted in "image: ghcr.io/acme/app/helm@$digest" 'SERVICE_VERSION: sha-abc'; do
  grep -qF "$wanted" <<<"$rendered" || { echo "FAIL: not deployed: $wanted" >&2; exit 1; }
done
echo "ok: a deploy pins its images and records its version"

sed -i.bak '/^harbor /d' "$work/images.txt"
cp -R "$root/infra/k8s/overlays/staging/kustomization.yaml" "$work/release/infra/k8s/overlays/staging/"
: >"$work/log"
if PATH="$work:$PATH" "$root/.github/scripts/deploy-release.sh" "$work/release" staging "$work/images.txt" sha-abc >/dev/null 2>&1; then
  echo "FAIL: an image without a digest must stop the deploy" >&2; exit 1
fi
[[ ! -s "$work/log" ]] || { echo "FAIL: something was applied" >&2; exit 1; }
echo "ok: an image without a digest stops it before anything is applied"
