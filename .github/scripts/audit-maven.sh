#!/usr/bin/env bash
# Audits the dependencies the Flink job's shaded jar ships (services/flink):
# CycloneDX lists the runtime scope only (compile + runtime; the Flink
# cluster supplies the `provided` artifacts and tests never ship), and
# osv-scanner matches it against OSV, which needs no API key. Fails on any
# known vulnerability. Exceptions live in services/flink/osv-scanner.toml,
# each with a reason and an ignoreUntil date.
# Needs Maven and osv-scanner on PATH (install-audit-tools.sh osv-scanner).
set -euo pipefail

CYCLONEDX_MAVEN_PLUGIN=org.cyclonedx:cyclonedx-maven-plugin:2.9.1
root="$(cd "$(dirname "$0")/../.." && pwd)"
out="$(mktemp -d)"

(cd "$root/services/flink" && mvn -B -q "${CYCLONEDX_MAVEN_PLUGIN}:makeBom" \
  -DincludeTestScope=false -DincludeProvidedScope=false -DincludeSystemScope=false \
  -DoutputFormat=json -DoutputName=bom.cdx -DoutputDirectory="$out")

osv-scanner scan source --config "$root/services/flink/osv-scanner.toml" -L "$out/bom.cdx.json"
