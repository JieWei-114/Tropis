#!/usr/bin/env bash
# Pins every image of a Kustomize overlay to the digests of a list
# (resolve-images.sh). The overlays name their images with the tag
# `set-by-deploy`, which no registry has, so an overlay applied without this
# step fails to pull with that name in the error instead of running whatever
# a moving tag points at.
#
#   pin-images.sh <overlay dir> images.txt
# Needs kustomize.
set -euo pipefail

overlay="$1"
pins=()
while read -r image ref; do pins+=("ghcr.io/tropis/$image=$ref"); done <"$2"

cd "$overlay"
kustomize edit set image "${pins[@]}"

# Every image is pinned by digest now; a `set-by-deploy` left means an image
# the overlay names that this list does not, which would fail to pull.
rendered=$(kustomize build .)
if grep -q ':set-by-deploy' <<<"$rendered"; then
  echo "images still unpinned in $overlay:" >&2
  grep -E '^\s+(- )?image:.*:set-by-deploy' <<<"$rendered" >&2
  exit 1
fi
grep -E '^\s+(- )?image:' <<<"$rendered" | sort -u
