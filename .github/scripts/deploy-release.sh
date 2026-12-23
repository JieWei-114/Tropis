#!/usr/bin/env bash
# Deploys one release to prod: pins its images to the digests CI signed, sets
# its version and rolls it out. Rolling back is the same thing with an earlier
# release and --reverse, so routes, limits and policies go back too, not only
# the pods (`kubectl rollout undo` returns nothing else).
#
#   deploy-release.sh <checkout of the release's tag> <vX.Y.Z> [--reverse]
#
# The manifests and the image list are the release's own; the order is this
# checkout's (rollout.sh).
set -euo pipefail

release="$1"
version="$2"
here="$(cd "$(dirname "$0")" && pwd)"
overlay="$release/infra/k8s/overlays/prod"

"$release/.github/scripts/pin-images.sh" "$overlay" "$version"
(cd "$overlay" && kustomize edit set configmap backend-config --namespace tropis \
  --from-literal="SERVICE_VERSION=$version")
"$here/rollout.sh" "$overlay" "${@:3}"
# What the next deploy goes back to if it fails.
kubectl annotate namespace tropis "tropis.dev/release=$version" --overwrite
