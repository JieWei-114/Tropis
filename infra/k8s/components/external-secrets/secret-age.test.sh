#!/bin/sh
# Runs secret-age.sh in the image the cluster runs it in (its `date` and `sed`
# are busybox's).
set -eu
cd "$(dirname "$0")"
docker run --rm -i -v "$PWD:/rotation:ro" busybox:1.37 sh <<'IN'
set -eu
printf '# a comment\n\nYOUNG 30 a\nEDGE 30 a\nOLD 30 b\nNO_DATE 30 c\nOFF 30 a\nNEVER - not secret\n' > /tmp/rotation
ago() { date -u -d "@$(($(date -u +%s) - $1 * 86400))" +%Y-%m-%d; }
check() { sh /rotation/secret-age.sh /tmp/rotation /tmp/dates; }

printf '{"YOUNG":"%s","EDGE":"%s","OLD":"%s","OFF":"unused"}' "$(ago 1)" "$(ago 30)" "$(ago 31)" > /tmp/dates
if out=$(check); then echo 'an old secret passed'; exit 1; fi
[ "$out" = 'OLD: 31 days old, at most 30 (owner: b)
NO_DATE: no date of its last change (owner: c)' ] || { echo "$out"; exit 1; }

printf '{"YOUNG": "%s", "EDGE": "%s",\n "OLD": "%s", "NO_DATE": "%s", "OFF": "unused"}' "$(ago 1)" "$(ago 2)" "$(ago 3)" "$(ago 4)" > /tmp/dates
check
IN
echo 'secret-age: ok'
