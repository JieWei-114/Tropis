# Build from the repo root (pnpm workspace):
#   docker build -f apps/frontend/helm/Dockerfile .

# ── Stage 1: build ────────────────────────────────────────────────────────────
FROM node:22-alpine AS builder

WORKDIR /app

# pnpm comes from the root package.json `packageManager` field.
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable

# Copy workspace manifests first — Docker layer cache skips install
# when only source files change
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/frontend/helm/package.json ./apps/frontend/helm/
COPY apps/backend/package.json ./apps/backend/
COPY packages/shared/package.json ./packages/shared/
COPY packages/design-tokens/package.json ./packages/design-tokens/
COPY packages/contracts-errors/package.json ./packages/contracts-errors/
COPY packages/contracts-events/package.json ./packages/contracts-events/
COPY packages/sdk/package.json ./packages/sdk/
COPY e2e/package.json ./e2e/

RUN pnpm install --frozen-lockfile --filter @tropis/helm...

# Copy source (frontend + the workspace packages it consumes as raw TS)
COPY apps/frontend/helm/ ./apps/frontend/helm/
COPY packages/sdk/ ./packages/sdk/
COPY packages/shared/ ./packages/shared/
COPY packages/design-tokens/ ./packages/design-tokens/
COPY packages/contracts-errors/ ./packages/contracts-errors/

# One image for every environment: the endpoints come from /config.js, which the
# container writes when it starts (docker/render-config.sh). VITE_RELEASE says
# what was built, the same everywhere (the `service.version` of its telemetry).
ARG VITE_RELEASE=
# `true` for one release takes a broken service worker away (vite.config.ts).
ARG PWA_SELF_DESTROY=
ENV VITE_RELEASE=$VITE_RELEASE \
    PWA_SELF_DESTROY=$PWA_SELF_DESTROY \
    VITE_RUNTIME_CONFIG=true

# Builds the workspace packages it uses first (prebuild).
RUN pnpm --filter @tropis/helm build
# Fails if the inline-script hash in nginx.conf is stale.
RUN node apps/frontend/helm/scripts/csp.mjs \
      apps/frontend/helm/nginx.conf apps/frontend/helm/dist/index.html

# The source maps hold the source, so nginx never gets them.
RUN mkdir /sourcemaps && find apps/frontend/helm/dist -name '*.map' -exec mv {} /sourcemaps/ \;

# ── Source maps only ───────────────────────────────────────────────────────────
# docker build --target sourcemaps --output <dir> …: what `make symbolicate`
# reads. Nothing keeps them: build them from the commit that VITE_RELEASE names.
FROM scratch AS sourcemaps
COPY --from=builder /sourcemaps /

# ── Stage 2: production image ──────────────────────────────────────────────────
FROM nginx:alpine AS runner

# SPA-aware nginx config (fallback to index.html, gzip, security headers). The
# script fills in this environment's endpoints at start, into /var/run: the root
# filesystem is read-only in Kubernetes.
COPY apps/frontend/helm/nginx.conf /etc/nginx/tropis.conf.template
COPY apps/frontend/helm/docker/render-config.sh /docker-entrypoint.d/40-tropis-config.sh
RUN echo 'include /var/run/tropis/server.conf;' > /etc/nginx/conf.d/default.conf

COPY --from=builder /app/apps/frontend/helm/dist /usr/share/nginx/html

# Runs fine as the non-root "nginx" user (uid 101): listens on 8080 and the
# K8s deployment mounts emptyDir volumes over /var/cache/nginx and /var/run.
EXPOSE 8080

CMD ["nginx", "-g", "daemon off;"]
