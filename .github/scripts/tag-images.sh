#!/usr/bin/env bash
# Gives the images of a list (resolve-images.sh) one more tag. Nothing is
# rebuilt or changed: the tag names the same digest. A tag that already names
# another digest is refused, since these tags record what happened:
#
#   tag-images.sh images.txt staging-<commit>   passed on staging (deploy-staging.yml)
#   tag-images.sh images.txt vX.Y.Z             released (deploy-prod.yml)
set -euo pipefail

images="$1"
tag="$2"

digest_of() { docker buildx imagetools inspect "$1" --format '{{json .Manifest}}' 2>/dev/null | jq -r .digest; }

while read -r _ ref; do
  target="${ref%@*}:$tag"
  current=$(digest_of "$target" || true)
  if [[ -n "$current" && "$current" != "${ref#*@}" ]]; then
    echo "$target is already $current, not ${ref#*@}" >&2
    exit 1
  fi
  # A copy: the default wraps a single image in a new index, whose digest
  # nobody scanned or signed.
  docker buildx imagetools create --prefer-index=false --tag "$target" "$ref" </dev/null
  [[ "$(digest_of "$target")" == "${ref#*@}" ]] || { echo "$target is not ${ref#*@}" >&2; exit 1; }
done <"$images"
