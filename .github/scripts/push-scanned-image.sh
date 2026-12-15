#!/usr/bin/env bash
# Pushes an image CI built and scanned (already loaded into the local Docker
# engine) to GHCR, unchanged: it is only retagged, so the pushed image is
# the scanned one. Tags: `sha-<commit>` always (immutable by convention:
# nothing else writes it) and the version on a release tag. Writes the
# registry digest to the step outputs `name` and `digest`, which the
# attestation steps sign and deploy-prod.yml deploys.
#
#   push-scanned-image.sh <local image> <image name, e.g. backend-public>
set -euo pipefail

local_image="$1"
name="ghcr.io/${GITHUB_REPOSITORY,,}/$2" # registry paths must be lowercase

docker tag "$local_image" "$name:sha-$GITHUB_SHA"
docker push "$name:sha-$GITHUB_SHA"
if [[ "$GITHUB_REF" == refs/tags/v* ]]; then
  docker tag "$local_image" "$name:$GITHUB_REF_NAME"
  docker push "$name:$GITHUB_REF_NAME"
fi

# The digest the registry serves for the tag (manifest or index), the value
# a `name@sha256:...` reference resolves.
digest=$(docker buildx imagetools inspect "$name:sha-$GITHUB_SHA" --format '{{json .Manifest}}' | jq -r .digest)
[[ "$digest" == sha256:* ]] || { echo "no digest for $name:sha-$GITHUB_SHA" >&2; exit 1; }

echo "Pushed $name@$digest"
{
  echo "name=$name"
  echo "digest=$digest"
} >> "$GITHUB_OUTPUT"
