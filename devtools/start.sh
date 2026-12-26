#!/usr/bin/env bash
# From a fresh clone to a console with data in it, in one command
# (`make start`), and how long each part took. Run it any day: what is
# already there is kept.
#
#   start.sh           stays up, in watch mode, until Ctrl-C
#   start.sh --check   ends once somebody can sign in (.github/workflows/first-run.yml)
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

started=$SECONDS
report=()
step() { # <what> <command>...
  local from=$SECONDS
  echo "── $1"
  "${@:2}"
  report+=("$(printf '%4ds  %s' $((SECONDS - from)) "$1")")
}
until_answers() { # <url>
  for _ in $(seq 1 180); do
    curl -sf -o /dev/null "$1" && return
    kill -0 "$dev" 2>/dev/null || break
    sleep 1
  done
  echo "$1 does not answer: docs/development.md#troubleshooting" >&2
  return 1
}
# The real path: the console's own sign-in call, as the seeded admin.
sign_in() {
  curl -sf -o /dev/null http://localhost:5173 &&
    curl -sf -o /dev/null http://localhost:50051/tropis.auth.v1.AuthService/Login \
      -H 'content-type: application/json' -H 'x-tenant-id: dev' \
      -d '{"email":"admin@example.com","password":"Password123!"}'
}

# The console works right after the seed: both call from one address, so they
# share its rate limit. 40 calls are a few pages opened.
opens_pages() {
  local token
  token=$(curl -sf http://localhost:50051/tropis.auth.v1.AuthService/Login \
    -H 'content-type: application/json' -H 'x-tenant-id: dev' \
    -d '{"email":"admin@example.com","password":"Password123!"}' |
    sed -n 's/.*"accessToken":"\([^"]*\)".*/\1/p')
  [[ -n "$token" ]] || return 1
  for _ in $(seq 1 40); do
    curl -sf -o /dev/null http://localhost:50051/tropis.user.v1.UserService/GetMe \
      -H 'content-type: application/json' -H 'x-tenant-id: dev' \
      -H "authorization: Bearer $token" -d '{}' || return 1
  done
}

docker info >/dev/null 2>&1 || { echo "Docker is not running: start it first" >&2; exit 1; }

step 'packages and .env files' make --no-print-directory install
step 'datastores (the first time: downloads)' make --no-print-directory up-wait
step 'schema' make --no-print-directory migrate

from=$SECONDS
echo '── backend and console'
set -m # a process group of its own, so that all of it can be ended
pnpm dev &
dev=$!
set +m
trap 'kill -- "-$dev" 2>/dev/null || true' EXIT
until_answers http://localhost:9464/readyz
until_answers http://localhost:5173
report+=("$(printf '%4ds  %s' $((SECONDS - from)) 'backend and console')")

step 'demo data' make --no-print-directory seed
sign_in || { echo 'the console does not answer, or admin@example.com cannot sign in' >&2; exit 1; }
[[ "${1:-}" != --check ]] || opens_pages || { echo 'signed in, but the pages of the console are refused' >&2; exit 1; }

printf '\n%s\n' "${report[@]}"
printf '%4ds  in all\n\nhttp://localhost:5173, sign in as admin@example.com / Password123!\n' $((SECONDS - started))
[[ "${1:-}" == --check ]] || wait "$dev"
