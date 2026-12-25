#!/usr/bin/env bash
# The whole of Tropis in a local Kubernetes cluster, from images: the roles as
# they ship, in the rollout order Argo CD follows in production, on the datastores
# `make up` runs. CI does the same to every change, with the images it scanned.
#
#   kind.sh up              cluster, images, rollout
#   kind.sh data            the data platform (data/k8s) into the same cluster,
#                           on the stores of `make up-lakehouse`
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

cluster() {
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
}

# The images an overlay names, from Docker into the cluster.
load() {
  local images image
  images=$(kubectl kustomize "$1" | yq ea -o=json '[.]' |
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
}

up() {
  cluster

  # Envoy Gateway, as docs/deployment.md#gateway installs it.
  kubectl apply --server-side -f \
    https://github.com/envoyproxy/gateway/releases/download/v1.10.1/install.yaml >/dev/null
  kubectl -n envoy-gateway-system rollout status deployment/envoy-gateway --timeout=180s
  kubectl apply -f "$root/infra/k8s/cluster/gatewayclass.yaml"

  load "$overlay"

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

data() {
  local overlay="$root/data/k8s/overlays/local-kind"
  cluster
  load "$overlay"
  # The operator, without its webhook: that one needs cert-manager.
  kubectl create namespace flink-operator --dry-run=client -o yaml | kubectl apply -f - >/dev/null
  docker run --rm alpine/helm:3.16.4 template flink-operator flink-kubernetes-operator \
    --repo https://archive.apache.org/dist/flink/flink-kubernetes-operator-1.16.1/ \
    -n flink-operator --include-crds --set webhook.create=false --set 'watchNamespaces={tropis-data}' \
    --set jobServiceAccount.create=false --set rbac.jobRole.create=false >"$KUBECONFIG.operator"
  # The namespace first: the operator's roles for it live there.
  kubectl apply -f "$root/data/k8s/base/namespace.yaml" >/dev/null
  kubectl apply --server-side -f "$KUBECONFIG.operator" >/dev/null
  rm "$KUBECONFIG.operator"
  # A Job cannot change: each run makes them anew.
  kubectl -n tropis-data delete jobs --all --ignore-not-found >/dev/null
  # The bucket of the jobs' own state; the lake's is made by polaris-init.
  docker run --rm --network "$datastores" curlimages/curl:8.17.0 -s -o /dev/null -X PUT \
    http://seaweedfs:8333/flink-kind --aws-sigv4 aws:amz:us-east-1:s3 --user tropis:tropis_dev_password
  kubectl apply -k "$overlay" >/dev/null
  if ! { kubectl -n tropis-data wait job --all --for=condition=Complete --timeout=600s &&
    kubectl -n tropis-data wait deployment --all --for=condition=Available --timeout=600s &&
    kubectl -n tropis-data wait flinkdeployment --all --for=jsonpath='{.status.jobStatus.state}'=RUNNING --timeout=300s; }; then
    kubectl -n tropis-data get pods,flinkdeployments -o wide
    kubectl -n tropis-data get events --sort-by=.lastTimestamp | tail -40
    return 1
  fi
}

forward() {
  kind export kubeconfig --name "$cluster" --quiet
  # The one way in, as in production; its ports are overlays/local-kind/gateway.yaml.
  local ports="8087 8089 3100 50051 50071" envoy port
  # Taken already, it would answer the check below in the cluster's place.
  for port in $ports; do
    if (: <"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
      echo "something else listens on localhost:$port (\`make dev\` uses 3100, 50051 and 50071)" >&2
      return 1
    fi
  done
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
    echo "console http://localhost:8087, site http://localhost:8089 (Ctrl-C ends)"
    wait
  else
    "$@"
  fi
}

case "${1:-}" in
  up) up ;;
  data) data ;;
  forward) forward "${@:2}" ;;
  down)
    docker rm -f "$gate" >/dev/null 2>&1 || true
    kind delete cluster --name "$cluster"
    ;;
  *)
    sed -n '2,16s/^# \{0,1\}//p' "${BASH_SOURCE[0]}" >&2
    exit 2
    ;;
esac
