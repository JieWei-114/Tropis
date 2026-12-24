#!/usr/bin/env bash
# Compares every screen with its committed picture (make test-visual). The
# browser runs in Playwright's container, on the architecture CI has, and the
# console on this machine, so a picture made here is the one CI makes.
#
#   e2e/visual/run.sh                      compare
#   e2e/visual/run.sh --update-snapshots   take new ones, then review them
set -euo pipefail
cd "$(dirname "$0")/.."

version=$(node -p "require('@playwright/test/package.json').version")
port=${VISUAL_BROWSER_PORT:-3999}
container=$(docker run --rm -d --init --platform linux/amd64 --ipc=host \
  -p "127.0.0.1:$port:3000" "mcr.microsoft.com/playwright:v$version-noble" \
  npx -y "playwright@$version" run-server --port 3000 --host 0.0.0.0)
trap 'docker stop -t 1 "$container" >/dev/null' EXIT

for _ in $(seq 1 90); do
  docker logs "$container" 2>&1 | grep -q 'Listening on' && break
  sleep 1
done
VISUAL_BROWSER="ws://127.0.0.1:$port/" \
  pnpm exec playwright test -c playwright.visual.config.ts "$@"
