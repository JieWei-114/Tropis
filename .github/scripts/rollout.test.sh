#!/usr/bin/env bash
# Tests rollout.sh with a kubectl that only records what it is asked. Needs
# kubectl (to render), jq and yq.
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
overlay="$root/infra/k8s/overlays/local-kind"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
real_kubectl=$(command -v kubectl)
export real_kubectl work

# `kustomize` is real. `apply` records the objects, `rollout status` the name;
# the Deployment or Job named in $FAIL never comes up.
cat >"$work/kubectl" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  kustomize*) exec "$real_kubectl" "$@" ;;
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
esac
STUB
chmod +x "$work/kubectl"

run() {
  : >"$work/log"
  PATH="$work:$PATH" "$root/.github/scripts/rollout.sh" "$overlay" >/dev/null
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
before "wait backend-public" "apply Deployment/helm"
echo "ok: a release goes schema, consumers, API, clients"

# Every object the overlay renders is applied, once.
diff <(kubectl kustomize "$overlay" | yq ea -o=json '[.]' |
  jq -r '.[] | "apply " + .kind + "/" + .metadata.name' | sort) <(grep '^apply' "$work/log" | sort)
echo "ok: nothing is left out"

if FAIL=backend-migrate run 2>/dev/null; then echo "FAIL: a failed migration must fail the rollout" >&2; exit 1; fi
[[ -z "$(line 'apply Deployment/backend-worker-events')" ]] || { echo "FAIL: the worker was touched" >&2; exit 1; }
echo "ok: a failed migration stops the rollout before any pod"

if FAIL=backend-worker-events run; then echo "FAIL: a role that is not up must fail the rollout" >&2; exit 1; fi
[[ -z "$(line 'apply Deployment/backend-public')" ]] || { echo "FAIL: public was touched" >&2; exit 1; }
echo "ok: a role that does not come up stops the rollout before the others"

# With a store of its own in the cluster: the schema job needs it up.
cp -R "$root/infra/k8s" "$work/k8s"
mkdir "$work/k8s/overlays/with-neo4j"
printf '%s\n' 'resources: [../prod]' 'components: [../../components/neo4j]' >"$work/k8s/overlays/with-neo4j/kustomization.yaml"
overlay="$work/k8s/overlays/with-neo4j" run
before "wait neo4j" "apply Job/backend-migrate"
echo "ok: a StatefulSet is waited for like a Deployment"
