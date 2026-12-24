#!/usr/bin/env bash
# The whole of Tropis in a local Kubernetes cluster, from images: the roles as
# they ship, deployed by the script that deploys production, on the datastores
# `make up` runs. CI does the same to every change, with the images it scanned.
#
#   kind.sh up              cluster, images, rollout
#   kind.sh forward <cmd>   runs <cmd> with the apps on their localhost ports
#                           (no command: until Ctrl-C)
#   kind.sh down            deletes the cluster
#
# The images are tropis/<name>:local in Docker, or IMAGES_DIR/<name>.tar.zst.
# Needs docker, kind, kubectl, jq and yq (mikefarah).
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
cluster="${KIND_CLUSTER:-tropis}"
datastores="${COMPOSE_PROJECT_NAME:-tropis}_default"
overlay="$root/infra/k8s/overlays/local-kind"
gate="$cluster-host"
# Never the cluster the user's kubectl happens to be on.
KUBECONFIG=$(mktemp)
export KUBECONFIG
pids=()
cleanup() {
  ((${#pids[@]} == 0)) || kill "${pids[@]}" 2>/dev/null || true
  rm -f "$KUBECONFIG"
}
trap cleanup EXIT

up() {
  if ! grep -qx "$cluster" <<<"$(kind get clusters 2>/dev/null)"; then
    # KUBECONFIG is this script's own; `kind export kubeconfig` adds the
    # cluster to the user's.
    kind create cluster --name "$cluster" --wait 120s \
      --image kindest/node:v1.36.1@sha256:3489c7674813ba5d8b1a9977baea8a6e553784dab7b84759d1014dbd78f7ebd5
  fi
  kind export kubeconfig --name "$cluster"

  docker rm -f "$gate" >/dev/null 2>&1 || true
  docker create --name "$gate" --network kind --network-alias host.docker.internal \
    haproxy:3.2-alpine@sha256:b0277d2d1dd31051fc74fe5f81b3ed1c9df10046b43a5ec3cf7eb3ce1e7a7d62 >/dev/null
  docker cp "$root/infra/kind/haproxy.cfg" "$gate:/usr/local/etc/haproxy/haproxy.cfg"
  docker network connect "$datastores" "$gate"
  docker start "$gate" >/dev/null

  # Envoy Gateway, as docs/deployment.md#gateway installs it.
  kubectl apply --server-side -f \
    https://github.com/envoyproxy/gateway/releases/download/v1.10.1/install.yaml >/dev/null
  kubectl -n envoy-gateway-system rollout status deployment/envoy-gateway --timeout=180s
  kubectl apply -f "$root/infra/k8s/cluster/gatewayclass.yaml"

  local images image
  images=$(kubectl kustomize "$overlay" | yq ea -o=json '[.]' |
    jq -r '[.. | .image? | strings | select(startswith("tropis/"))] | unique | .[]')
  for image in $images; do
    if [[ -n "${IMAGES_DIR:-}" ]]; then
      local name="${image#tropis/}"
      local archive="$IMAGES_DIR/${name%%:*}.tar"
      # One at a time: unpacked, all of them would fill a CI runner's disk.
      zstd -d -q -f "$archive.zst" -o "$archive"
      kind load image-archive "$archive" --name "$cluster"
      rm "$archive"
    else
      kind load docker-image "$image" --name "$cluster"
    fi
  done

  if ! "$root/.github/scripts/rollout.sh" "$overlay"; then
    kubectl -n tropis get pods -o wide
    kubectl -n tropis get events --sort-by=.lastTimestamp | tail -40
    local pod
    for pod in $(kubectl -n tropis get pods -o json | jq -r '
      .items[] | select(.status.phase != "Succeeded" and
        ([.status.conditions[]? | select(.type == "Ready" and .status == "True")] == [])) | .metadata.name'); do
      echo "── $pod"
      kubectl -n tropis logs "$pod" --tail=30 || true
    done
    return 1
  fi
  kubectl -n tropis wait gateway/public --for=condition=Programmed --timeout=180s
}

forward() {
  kind export kubeconfig --name "$cluster" --quiet
  # The one way in, as in production; its ports are overlays/local-kind/gateway.yaml.
  local ports="8088 8089 3100 50051 50071" envoy port
  envoy=$(kubectl -n envoy-gateway-system get service -o name \
    -l gateway.envoyproxy.io/owning-gateway-name=public)
  # shellcheck disable=SC2086 # several ports
  kubectl -n envoy-gateway-system port-forward "$envoy" $ports >/dev/null &
  pids+=($!)
  disown
  for port in $ports; do
    for _ in $(seq 1 30); do
      (: <"/dev/tcp/127.0.0.1/$port") 2>/dev/null && continue 2
      sleep 1
    done
    echo "nothing answers on localhost:$port" >&2
    return 1
  done
  if (($# == 0)); then
    echo "console http://localhost:8088, site http://localhost:8089 (Ctrl-C ends)"
    wait
  else
    "$@"
  fi
}

case "${1:-}" in
  up) up ;;
  forward) forward "${@:2}" ;;
  down)
    docker rm -f "$gate" >/dev/null 2>&1 || true
    kind delete cluster --name "$cluster"
    ;;
  *)
    sed -n '2,14s/^# \{0,1\}//p' "${BASH_SOURCE[0]}" >&2
    exit 2
    ;;
esac
