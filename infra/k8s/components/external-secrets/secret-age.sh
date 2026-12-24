#!/bin/sh
# Fails when a secret is older than rotation.txt lets it get, or when nobody
# wrote down when it was last changed. It sees dates, never a value.
#
#   secret-age.sh rotation.txt dates.json    {"JWT_PRIVATE_KEY":"2026-12-24", ...}
#
# `unused` in place of a date: the feature that needs the key is off.
set -eu
rotation=$1
dates=$(tr -d ' {}"\n' < "$2" | tr ',' '\n')
now=$(date -u +%s)
bad=0
while read -r key days owner; do
  case "$key" in '' | '#'*) continue ;; esac
  [ "$days" = - ] && continue
  changed=$(printf '%s\n' "$dates" | sed -n "s/^$key://p")
  if [ "$changed" = unused ]; then continue; fi
  if ! at=$(date -u -d "$changed 00:00:00" +%s 2>/dev/null) || [ -z "$changed" ]; then
    echo "$key: no date of its last change (owner: $owner)"
    bad=1
    continue
  fi
  age=$(((now - at) / 86400))
  if [ "$age" -gt "$days" ]; then
    echo "$key: $age days old, at most $days (owner: $owner)"
    bad=1
  fi
done < "$rotation"
[ "$bad" = 1 ] || echo 'every secret is young enough'
exit "$bad"
