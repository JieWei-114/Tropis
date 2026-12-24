#!/usr/bin/env bash
# Prints every image of a release as `<image> <registry path>@<digest>`, after
# checking the provenance CI signed for this repository: an image pushed by
# anything else fails. pin-images.sh and tag-images.sh read the list, so what
# is tested, tagged and deployed is one set of digests, whatever happens to
# the tags meanwhile.
#
#   resolve-images.sh <checkout of the release> <tag> > images.txt
#     sha-<commit>      what CI pushed from master
#     staging-<commit>  the same images, once they passed on staging
#     vX.Y.Z            a release that was deployed to production
#
# Needs docker (buildx imagetools), gh (logged in, for the attestation), jq,
# and GITHUB_REPOSITORY (owner/repo) in the environment.
set -euo pipefail

release="$1"
tag="$2"
# Registry paths must be lowercase; tr, not ${,,}, which macOS's bash 3.2 lacks.
repo="ghcr.io/$(tr '[:upper:]' '[:lower:]' <<<"$GITHUB_REPOSITORY")"
# The backend's roles (apps/backend/roles.json), then the other images.
images=()
while IFS= read -r role; do images+=("backend-$role"); done < <(jq -r '.roles | keys_unsorted[]' "$release/apps/backend/roles.json")
images+=(helm harbor keys)

for image in "${images[@]}"; do
  digest=$(docker buildx imagetools inspect "$repo/$image:$tag" --format '{{json .Manifest}}' | jq -r .digest)
  [[ "$digest" == sha256:* ]] || { echo "no image $repo/$image:$tag" >&2; exit 1; }
  gh attestation verify "oci://$repo/$image@$digest" --repo "$GITHUB_REPOSITORY" >/dev/null
  echo "$image $repo/$image@$digest"
done
