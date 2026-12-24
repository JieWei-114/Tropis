#!/bin/sh
# Renders what differs per environment when the container starts, from its
# environment variables (infra/k8s: ConfigMap helm-config), so the image tested
# on staging is the image that runs in production:
#   config.js     the endpoints src/lib/env.ts reads
#   server.conf   nginx.conf with the same origins in the CSP's connect-src
# The nginx image runs it before nginx (/docker-entrypoint.d), and a failure
# here stops the container: a console that calls the wrong host must not start.
set -eu

out="${TROPIS_CONFIG_DIR:-/var/run/tropis}"
template="${TROPIS_NGINX_TEMPLATE:-/etc/nginx/tropis.conf.template}"
newline='
'

fail() {
  echo "render-config: $1" >&2
  exit 1
}

# Both files are code the browser or nginx runs. The patterns admit no quote,
# space, semicolon or newline, so no value can add to either.
check() { # <key> <pattern> <what it should be>
  eval "value=\${$1:-}"
  [ -n "$value" ] || fail "$1 is not set: $3"
  case "$value" in *"$newline"*) fail "$1 has more than one line" ;; esac
  printf '%s\n' "$value" | grep -Eq "$2" || fail "$1 is not $3: $value"
}
url='^(https?|wss?)://[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._~/-]*)?$'

for key in VITE_API_BASE_URL VITE_RPC_URL VITE_ADMIN_RPC_URL VITE_WS_URL VITE_SITE_URL; do
  check "$key" "$url" 'an absolute URL, e.g. https://api.example.com'
done
check VITE_TENANT_ID '^[A-Za-z0-9][A-Za-z0-9_.-]*$' 'a tenant id'
VITE_OTLP_URL="${VITE_OTLP_URL:-}"
[ -z "$VITE_OTLP_URL" ] || check VITE_OTLP_URL "$url" 'an absolute URL'
VITE_TRACES_SAMPLE_RATIO="${VITE_TRACES_SAMPLE_RATIO:-1}"
check VITE_TRACES_SAMPLE_RATIO '^(0(\.[0-9]+)?|1(\.0+)?)$' 'a number from 0 to 1'

# The human check on sign-up loads its script and frame from Cloudflare.
VITE_TURNSTILE_SITE_KEY="${VITE_TURNSTILE_SITE_KEY:-}"
challenge=
if [ -n "$VITE_TURNSTILE_SITE_KEY" ]; then
  check VITE_TURNSTILE_SITE_KEY '^[A-Za-z0-9_-]+$' 'a Turnstile site key'
  challenge='https://challenges.cloudflare.com'
fi

VITE_OAUTH_PROVIDERS="${VITE_OAUTH_PROVIDERS:-}"
[ -z "$VITE_OAUTH_PROVIDERS" ] ||
  check VITE_OAUTH_PROVIDERS '^(google|github)(,(google|github))*$' 'google, github or both, with a comma'
VITE_TOOL_URLS="${VITE_TOOL_URLS:-}"
tool='[a-z]+=https?://[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._~/-]*)?'
[ -z "$VITE_TOOL_URLS" ] ||
  check VITE_TOOL_URLS "^$tool(,$tool)*\$" 'a list like grafana=https://grafana.example.com,jaeger=https://…'

origin() { printf '%s\n' "$1" | sed -E 's#^([a-z]+://[^/]+).*#\1#'; }
connect="$(origin "$VITE_API_BASE_URL") $(origin "$VITE_RPC_URL") $(origin "$VITE_ADMIN_RPC_URL") $(origin "$VITE_WS_URL")"
# The presence socket: the same origin, as a websocket.
connect="$connect $(origin "$VITE_WS_URL" | sed 's#^http#ws#')"
[ -z "$VITE_OTLP_URL" ] || connect="$connect $(origin "$VITE_OTLP_URL")"
connect=$(printf '%s\n' "$connect" | tr ' ' '\n' | awk '!seen[$0]++' | paste -sd ' ' -)

mkdir -p "$out"
{
  printf 'window.__TROPIS_CONFIG__ = {'
  comma=
  for key in VITE_API_BASE_URL VITE_RPC_URL VITE_ADMIN_RPC_URL VITE_WS_URL VITE_SITE_URL VITE_TENANT_ID VITE_OTLP_URL VITE_TRACES_SAMPLE_RATIO VITE_TURNSTILE_SITE_KEY VITE_OAUTH_PROVIDERS VITE_TOOL_URLS; do
    eval "value=\$$key"
    printf '%s"%s":"%s"' "$comma" "$key" "$value"
    comma=,
  done
  printf '};\n'
} >"$out/config.js"
sed -e "s#__CSP_CONNECT_SRC__#$connect#g" \
  -e "s# *__CSP_CHALLENGE_SRC__#${challenge:+ $challenge}#g" "$template" >"$out/server.conf"
