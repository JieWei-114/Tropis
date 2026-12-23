# services/rust/signing — stateless HMAC signing gRPC service (Rust).
# The crate is a member of the Cargo workspace at the repo root, so the build
# copies the workspace manifests too. Build context MUST be the repo root
# (build.rs compiles ../../../proto/signing/v1):
#   docker build -f services/rust/signing/Dockerfile .

# Base images are pinned by digest (Dependabot's docker entry for this
# directory bumps tag and digest together), so a rebuild of the same commit
# uses the same bytes.

# ── Build stage ──────────────────────────────────────────────────────
FROM rust:1.97-slim-bookworm@sha256:2775a09d208ff0d7c1f50490c45b62db929e87ba1dcbc3f2132ac71a704bcdd3 AS build

# tonic-prost-build shells out to protoc.
RUN apt-get update && apt-get install -y --no-install-recommends protobuf-compiler \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Dependency layer cache: build a dummy main against the real manifests
# (workspace root + member) first so `cargo build` only recompiles our
# crate on source changes. --locked: the build resolves exactly Cargo.lock.
COPY Cargo.toml Cargo.lock rustfmt.toml ./
COPY services/rust/signing/Cargo.toml services/rust/signing/
# Every workspace member's manifest, so the workspace resolves to exactly
# Cargo.lock (--locked refuses a lock file that would change). The other
# members get an empty lib: signing depends on none of them, so none builds.
COPY services/rust/contracts-events/Cargo.toml services/rust/contracts-events/
RUN mkdir -p services/rust/contracts-events/src && touch services/rust/contracts-events/src/lib.rs
RUN mkdir services/rust/signing/src && echo 'fn main() {}' > services/rust/signing/src/main.rs \
    && cargo build --locked --release -p signing \
    && rm -rf services/rust/signing/src target/release/deps/signing* target/release/signing

# Real sources: the shared proto contract + this service.
COPY proto proto
COPY services/rust/signing/build.rs services/rust/signing/
COPY services/rust/signing/src services/rust/signing/src
RUN cargo build --locked --release -p signing

# ── Runtime stage ────────────────────────────────────────────────────
# Distroless: glibc and CA certificates, no shell or package manager, runs
# as the image's built-in `nonroot` user (uid 65532).
FROM gcr.io/distroless/cc-debian12:nonroot@sha256:9dac0a79194e45a7da0158a9c6da57b217585af0786db3845d1f0ec1a0dd182f
COPY --from=build /app/target/release/signing /usr/local/bin/signing
USER nonroot:nonroot
ENV GRPC_PORT=50052 OPS_PORT=9464
EXPOSE 50052 9464
ENTRYPOINT ["/usr/local/bin/signing"]
