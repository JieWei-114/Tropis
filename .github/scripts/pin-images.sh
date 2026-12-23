#!/usr/bin/env bash
# Pins every image of a Kustomize overlay to the digest CI pushed under
# `<tag>`, after checking the provenance CI signed for this repository: an
# image pushed by anything else fails. The overlays name their images with
# the tag `set-by-deploy`, which no registry has, so an overlay applied
# without this step fails to pull with that name in the error instead of
# running whatever a moving tag points at.
#
#   pin-images.sh <overlay dir> <tag>
#     prod:    pin-images.sh infra/k8s/overlays/prod v1.2.3       (deploy-prod.yml)
#     staging: pin-images.sh infra/k8s/overlays/staging sha-<commit>
#
# Needs docker (buildx imagetools), gh (logged in, for the attestation),
# kustomize, and GITHUB_REPOSITORY (owner/repo) in the environment.
set -euo pipefail

overlay="$1"
tag="$2"
# Registry paths must be lowercase; tr, not ${,,}: staging is pinned by hand,
# often on macOS, whose bash 3.2 lacks it.
repo="ghcr.io/$(tr '[:upper:]' '[:lower:]' <<<"$GITHUB_REPOSITORY")"
# The backend's roles (apps/backend/roles.json), then the other images.
roles_file="$(dirname "$0")/../../apps/backend/roles.json"
images=()
while IFS= read -r role; do images+=("backend-$role"); done < <(jq -r '.roles | keys_unsorted[]' "$roles_file")
images+=(helm harbor opa signing)

pins=()
for image in "${images[@]}"; do
  digest=$(docker buildx imagetools inspect "$repo/$image:$tag" --format '{{json .Manifest}}' | jq -r .digest)
  [[ "$digest" == sha256:* ]] || { echo "no image $repo/$image:$tag" >&2; exit 1; }
  gh attestation verify "oci://$repo/$image@$digest" --repo "$GITHUB_REPOSITORY" >/dev/null
  echo "$image $repo/$image@$digest"
  pins+=("ghcr.io/tropis/$image=$repo/$image@$digest")
done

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
