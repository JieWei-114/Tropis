# One Dockerfile, one image per role: build a role with `--target <role>`
# (roles.json). An image carries the role's own bundle (dist/<role>/, see
# esbuild.config.mjs) and the packages that bundle loads, nothing else: less to
# pull, and an advisory concerns only the roles that run the code.
#
# Debian (glibc), not Alpine: @temporalio/core-bridge ships glibc binaries only,
# and the aerospike and pulsar-client prebuilds target glibc as well.

# ── Build ─────────────────────────────────────────────────────────────────────
FROM node:26-bookworm-slim AS builder

WORKDIR /app

# pnpm comes from the root package.json `packageManager` field.
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable

# Workspace manifests first, so the install layer is cached when only sources change.
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/backend/package.json ./apps/backend/
COPY apps/frontend/helm/package.json ./apps/frontend/helm/
COPY packages/shared/package.json ./packages/shared/
COPY packages/design-tokens/package.json ./packages/design-tokens/
COPY packages/contracts-errors/package.json ./packages/contracts-errors/
COPY packages/contracts-events/package.json ./packages/contracts-events/
COPY packages/sdk/package.json ./packages/sdk/
COPY e2e/package.json ./e2e/

RUN pnpm install --frozen-lockfile --filter @tropis/backend...

COPY apps/backend/ ./apps/backend/
COPY packages/shared/ ./packages/shared/
COPY packages/contracts-errors/ ./packages/contracts-errors/
COPY packages/contracts-events/ ./packages/contracts-events/

# Builds the workspace packages first (prebuild).
RUN pnpm --filter @tropis/backend build

# ── Production dependencies ───────────────────────────────────────────────────
FROM node:26-bookworm-slim AS deps

WORKDIR /app

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/backend/package.json ./apps/backend/
COPY apps/frontend/helm/package.json ./apps/frontend/helm/
COPY packages/shared/package.json ./packages/shared/
COPY packages/contracts-errors/package.json ./packages/contracts-errors/
COPY packages/contracts-events/package.json ./packages/contracts-events/
COPY packages/sdk/package.json ./packages/sdk/
COPY e2e/package.json ./e2e/

# The root "prepare: husky" script would fail here (husky is a
# devDependency), so strip it first.
RUN npm pkg delete scripts.prepare \
    && pnpm install --frozen-lockfile --prod --filter @tropis/backend...

# ── The role's part of them ───────────────────────────────────────────────────
FROM deps AS role-deps
ARG ROLE
RUN test -n "$ROLE" || (echo "build with --build-arg ROLE=<a role in roles.json>" >&2; exit 1)
COPY apps/backend/scripts/prune-modules.mjs /tmp/
COPY --from=builder /app/apps/backend/dist/${ROLE}/packages.json /tmp/
RUN node /tmp/prune-modules.mjs /app apps/backend /tmp/packages.json

# ── Runtime base shared by every role ─────────────────────────────────────────
# No package manager or store.
FROM node:26-bookworm-slim AS runtime

# libyaml: the aerospike client's native addon links against it.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libyaml-0-2 \
    && rm -rf /var/lib/apt/lists/*

# The base image's package managers are not used at run time, and their
# bundled dependencies carry advisories of their own.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-* \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/yarn \
    /usr/local/bin/yarnpkg /usr/local/bin/corepack

# Numeric uid/gid so Kubernetes `runAsNonRoot` can verify the user.
RUN groupadd --gid 1001 appgroup \
    && useradd --uid 1001 --gid appgroup --no-create-home --shell /usr/sbin/nologin appuser

COPY --from=builder /app/packages/shared/dist /app/packages/shared/dist
COPY --from=builder /app/packages/contracts-errors/dist /app/packages/contracts-errors/dist
COPY --from=builder /app/packages/contracts-events/dist /app/packages/contracts-events/dist

WORKDIR /app/apps/backend
USER 1001

# ── Role ──────────────────────────────────────────────────────────────────────
# One stage for every role in roles.json: `--target role --build-arg ROLE=<name>`.
# The role's bundle goes to a fixed path, so the command is the same for all;
# its ports are listed in roles.json.
FROM runtime AS role
ARG ROLE
COPY --from=role-deps /app /app
COPY --from=builder /app/apps/backend/dist/${ROLE} ./dist/role
CMD ["node", "dist/role/main.js"]
