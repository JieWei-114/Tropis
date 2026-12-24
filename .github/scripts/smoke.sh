#!/usr/bin/env bash
# Asks a deployed environment, from outside, whether it serves: the way a user
# reaches it (DNS, certificate, Gateway, Service, pod), which no readiness
# probe crosses. Only reads. The addresses are the ones the overlay gives the
# console and the site, so a wrong one fails here too.
#
#   smoke.sh <overlay dir>
#
# Needs kubectl (to render), jq, yq (mikefarah) and curl.
set -euo pipefail

config=$(kubectl kustomize "$1" | yq ea -o=json '[.]' |
  jq 'map(select(.kind == "ConfigMap" and (.metadata.name | test("^(helm|harbor)-config")))) | map(.data) | add')
url() { jq -r --arg key "$1" '.[$key]' <<<"$config"; }

# A new route can take a moment to reach every Envoy.
get() { curl -fsS --max-time 10 --retry 5 --retry-delay 3 --retry-all-errors "$@"; }
expect() { # <what> <text the answer must contain> <curl arguments>
  local answer
  answer=$(get "${@:3}") || { echo "FAIL $1" >&2; exit 1; }
  [[ "$answer" == *"$2"* ]] || { echo "FAIL $1: no \"$2\" in the answer" >&2; exit 1; }
  echo "ok   $1"
}

expect 'API' '"status":"ok"' "$(url VITE_API_BASE_URL)/api/health"
expect 'public RPC' '"status":"ok"' -H 'content-type: application/json' -d '{}' \
  "$(url VITE_RPC_URL)/tropis.health.v1.HealthService/Check"
expect 'console' '<div id="root">' "$(url VITE_SITE_URL)/"
expect 'console configuration' "\"$(url VITE_API_BASE_URL)\"" "$(url VITE_SITE_URL)/config.js"
expect 'site, linking to the console' "\"$(url CONSOLE_URL)\"" "$(url SITE_URL)/"
expect 'sitemap, with its own address' "<loc>$(url SITE_URL)/" "$(url SITE_URL)/sitemap.xml"
