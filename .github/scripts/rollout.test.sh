#!/usr/bin/env bash
# Tests rollout.sh on the prod overlay with a kubectl that only records what
# it is asked. Needs kubectl (to render), jq and yq.
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
real_kubectl=$(command -v kubectl)
export real_kubectl work

# `kustomize` is real. `apply` records the objects, `rollout status` the name;
# the Deployment named in $FAIL never comes up.
cat >"$work/kubectl" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  kustomize*) exec "$real_kubectl" "$@" ;;
  apply*) jq -r '.items[] | "apply " + .kind + "/" + .metadata.name' >>"$work/log" ;;
  *"rollout status"*)
    name="${5#deployment/}"
    echo "wait $name" >>"$work/log"
    [[ "$name" != "${FAIL:-}" ]]
    ;;
esac
STUB
chmod +x "$work/kubectl"

run() {
  : >"$work/log"
  PATH="$work:$PATH" "$root/.github/scripts/rollout.sh" "$root/infra/k8s/overlays/prod" "$@" >/dev/null
}
line() { grep -nxF "$1" "$work/log" | cut -d: -f1; }
before() {
  local a b
  a=$(line "$1") b=$(line "$2")
  [[ -n "$a" && -n "$b" && "$a" -lt "$b" ]] || { echo "FAIL: \"$1\" should come before \"$2\"" >&2; exit 1; }
}

run
before "apply Service/backend-svc" "apply Deployment/backend-worker"
before "wait backend-worker" "apply Deployment/backend-public"
before "wait backend-public" "apply Deployment/helm"
before "wait helm" "apply HTTPRoute/app"
echo "ok: a release goes consumers, API, clients, routes"

# Every object the overlay renders is applied, once.
diff <(kubectl kustomize "$root/infra/k8s/overlays/prod" | yq ea -o=json '[.]' |
  jq -r '.[] | "apply " + .kind + "/" + .metadata.name' | sort) <(grep '^apply' "$work/log" | sort)
echo "ok: nothing is left out"

run --reverse
before "apply Service/backend-svc" "wait backend-public"
before "wait helm" "apply Deployment/backend-public"
before "wait backend-public" "apply Deployment/backend-worker"
echo "ok: the way back is the other way round, its config still first"

if FAIL=backend-worker run; then echo "FAIL: a role that is not up must fail the rollout" >&2; exit 1; fi
[[ -z "$(line 'apply Deployment/backend-public')" ]] || { echo "FAIL: public was touched" >&2; exit 1; }
echo "ok: a role that does not come up stops the rollout before the others"
