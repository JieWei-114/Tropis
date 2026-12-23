#!/usr/bin/env bash
# Installs the dependency-audit tools CI runs (ci.yml and audit.yml), each a
# pinned release verified against its SHA-256, into $RUNNER_TEMP/bin.
# Bump a version and its checksum together (the release's published
# checksum file for the linux x86_64 asset).
set -euo pipefail

CARGO_DENY_VERSION=0.22.3
CARGO_DENY_SHA256=f035cdae94653ba549241b4ef9e442b35649e9f7f5c1ee462381571763a9ff8c
OSV_SCANNER_VERSION=2.7.1
OSV_SCANNER_SHA256=fb7dab19a8bd9bbe5c3189f09d4b7ee1820c9553a23bac202648a56efd2f6ee8

bin="${RUNNER_TEMP:?}/bin"
mkdir -p "$bin"
cd "$RUNNER_TEMP"

for tool in "$@"; do
  case "$tool" in
    cargo-deny)
      asset="cargo-deny-${CARGO_DENY_VERSION}-x86_64-unknown-linux-musl.tar.gz"
      curl -fsSLo "$asset" "https://github.com/EmbarkStudios/cargo-deny/releases/download/${CARGO_DENY_VERSION}/${asset}"
      echo "${CARGO_DENY_SHA256}  ${asset}" | sha256sum --check --strict
      tar -xzf "$asset" --strip-components=1 -C "$bin" "${asset%.tar.gz}/cargo-deny"
      ;;
    osv-scanner)
      asset=osv-scanner_linux_amd64
      curl -fsSLo "$asset" "https://github.com/google/osv-scanner/releases/download/v${OSV_SCANNER_VERSION}/${asset}"
      echo "${OSV_SCANNER_SHA256}  ${asset}" | sha256sum --check --strict
      install -m 0755 "$asset" "$bin/osv-scanner"
      ;;
    *)
      echo "unknown tool: $tool" >&2
      exit 1
      ;;
  esac
done

echo "$bin" >> "${GITHUB_PATH:?}"
