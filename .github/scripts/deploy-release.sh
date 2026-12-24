#!/usr/bin/env bash
# Deploys one release to staging or prod: pins its images, sets its version
# and rolls it out. Rolling back is the same thing with an earlier release and
# --reverse, so routes, limits and policies go back too, not only the pods
# (`kubectl rollout undo` returns nothing else).
#
#   deploy-release.sh <checkout of the release> <staging|prod> images.txt <version> [--reverse]
#
# The manifests are the release's own; the images are a list from
# resolve-images.sh, and the order is this checkout's (rollout.sh).
set -euo pipefail

overlay="$1/infra/k8s/overlays/$2"
version="$4"
here="$(cd "$(dirname "$0")" && pwd)"

"$here/pin-images.sh" "$overlay" "$3"
# `tropis` is the ConfigMap's namespace in both overlays' own files; staging
# renames it as it renders.
(cd "$overlay" && kustomize edit set configmap backend-config --namespace tropis \
  --from-literal="SERVICE_VERSION=$version")
"$here/rollout.sh" "$overlay" "${@:5}"
# What the next deploy to prod goes back to if it fails.
namespace=$(kubectl kustomize "$overlay" | yq 'select(.kind == "Namespace") | .metadata.name')
kubectl annotate namespace "$namespace" "tropis.dev/release=$version" --overwrite
