#!/usr/bin/env bash
# Pushes an image CI built and scanned (already loaded into the local Docker
# engine) to GHCR as `sha-<commit>`, unchanged: it is only retagged, so the
# pushed image is the scanned one. Writes the registry digest to the step
# outputs `name` and `digest`, which the attestation steps sign. The later
# tags (passed on staging, released) name the same digest: tag-images.sh.
#
#   push-scanned-image.sh <local image> <image name, e.g. backend-public>
set -euo pipefail

name="ghcr.io/${GITHUB_REPOSITORY,,}/$2" # registry paths must be lowercase
tag="$name:sha-$GITHUB_SHA"

docker tag "$1" "$tag"
docker push "$tag"

# The digest the registry serves for the tag (manifest or index), the value
# a `name@sha256:...` reference resolves.
digest=$(docker buildx imagetools inspect "$tag" --format '{{json .Manifest}}' | jq -r .digest)
[[ "$digest" == sha256:* ]] || { echo "no digest for $tag" >&2; exit 1; }

echo "Pushed $name@$digest"
{
  echo "name=$name"
  echo "digest=$digest"
} >> "$GITHUB_OUTPUT"
