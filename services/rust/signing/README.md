# signing (Rust gRPC service)

`tropis.signing.v1.SigningService` — computes and verifies the HMAC-SHA256
request signatures specified in [docs/api-conventions.md](../../../docs/api-conventions.md)
(§ Request signing). Why it is a separate Rust service:
[docs/tech-decisions.md → Rust vs TypeScript](../../../docs/tech-decisions.md#rust-vs-typescript).

## What it does

- `ComputeSignature` — canonical string `METHOD \n PATH \n timestamp \n nonce \n sha256(body)` → `hex(HMAC-SHA256(secret, canonical))`. An unknown key id fails with `UNAUTHENTICATED` and a `google.rpc.ErrorInfo` detail naming the catalog code `API_KEY_UNKNOWN` (domain `tropis`), as the backend's RPC errors do.
- `VerifySignature` — timestamp window ±300 s (an unsigned distance, so no timestamp can overflow into the window), key lookup, constant-time compare (`subtle`). Returns `valid` + `reason` (`OK | SIGNATURE_EXPIRED | API_KEY_UNKNOWN | SIGNATURE_INVALID`).

Both are internal: every call must carry the caller's `x-service-token`
(constant-time compare against `SERVICE_TOKEN`); a missing or wrong token
answers `PERMISSION_DENIED` with ErrorInfo `FORBIDDEN`. Without it
`ComputeSignature` would sign anything for any key to whoever reaches the port.
The backend's native adapter sends its own `SERVICE_TOKEN`. Health needs no
token. The types are excluded from the browser SDK's codegen (`buf.gen.yaml`).

Byte-for-byte compatible with the TypeScript implementations — the shared
test vector in `src/domain/signature.rs` is pinned in sync with
`apps/backend/src/transport/http/guards/__tests__/signature.guard.spec.ts` and
`packages/sdk/src/signing/__tests__/signing.test.ts`.

**Deliberately NOT here:** nonce replay dedup — the backend's signature guard
claims each nonce through its `DEDUP` port (300 s). This service is pure
computation, so it is stateless and horizontally scalable.

## Layout

The reference implementation of the Rust service anatomy
([docs/project-structure.md → Rust service anatomy](../../../docs/project-structure.md#rust-service-anatomy)),
a member of the root Cargo workspace.

## Configuration

Secrets come from the environment, injected by the platform (Kubernetes: the
Secret External Secrets Operator syncs from Vault; compose: the dev defaults).
The service never reads Vault itself, and no secret has a default: a missing or
malformed one stops startup with an error naming the key and its shape.

| Env var                        | Default                 | Meaning                                                                                                                                                              |
| ------------------------------ | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `API_KEYS`                     | (required)              | JSON map keyId → `{"secret": "...", "tenantId": "..."}` (the backend's format; only `secret` is used here) or keyId → bare secret; at least one key, no empty secret |
| `SERVICE_TOKEN`                | (required)              | At least 32 characters; the `x-service-token` every caller must send (the backend's `SERVICE_TOKEN`)                                                                 |
| `GRPC_PORT`                    | `50052`                 | gRPC listen port                                                                                                                                                     |
| `OPS_PORT`                     | `9464`                  | `GET /metrics` (Prometheus); never routed by an ingress                                                                                                              |
| `SHUTDOWN_DELAY_MS`            | `10000`                 | After SIGTERM, how long health reports NOT_SERVING while calls are still answered, so load balancers stop routing here first                                         |
| `DRAIN_TIMEOUT_MS`             | `10000`                 | Then, the longest in-flight calls may take once accepting stopped; at least the 5 s request timeout                                                                  |
| `OTEL_EXPORTER_OTLP_ENDPOINT`  | unset                   | OTLP/HTTP base URL (`/v1/traces` is appended), plain HTTP to the collector; unset exports nothing. `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` takes the full URL instead   |
| `OTEL_SERVICE_NAME`            | `tropis-signing`        | Service name on exported spans                                                                                                                                       |
| `OTEL_TRACES_SAMPLER` / `_ARG` | parent-based, always on | Standard OpenTelemetry sampler variables                                                                                                                             |
| `RUST_LOG`                     | `info`                  | Log filter (JSON logs to stdout)                                                                                                                                     |

## Runtime behaviour

- **Hardening** (`src/grpc/hardening.rs`), on every call except health: a 5 s
  timeout (`DEADLINE_EXCEEDED`, `GATEWAY_TIMEOUT`), at most 1024 calls in
  flight with any further call shed at once (`UNAVAILABLE`,
  `SERVICE_UNAVAILABLE`), a handler panic answered `INTERNAL` while the process
  keeps serving, and a 1.06 MiB message limit (the backend's 1 MiB body limit
  plus the other fields). Connections use HTTP/2 keepalive (30 s, 10 s
  timeout) and are closed after 5 minutes (10 s grace), so long-lived client
  channels spread over new replicas after a scale-out.
- **Graceful shutdown** (`src/server.rs`): SIGTERM/SIGINT → health
  NOT_SERVING while calls are still answered for `SHUTDOWN_DELAY_MS` → stop
  accepting → in-flight calls drain within `DRAIN_TIMEOUT_MS` → the ops
  listener stops → buffered spans are flushed → exit 0. A pod's
  `terminationGracePeriodSeconds` must cover preStop + `SHUTDOWN_DELAY_MS` +
  `DRAIN_TIMEOUT_MS` + 5 s. `tests/shutdown_test.rs` sends SIGTERM to the real
  binary and checks each step.
- **Logs**: one line per call (`signature computed` / `signature verified` at
  info; `signature rejected` / `compute rejected` at warn with `key_id` and
  `reason`; a rejected caller token at warn), each carrying the call's span with
  `rpc.service`, `rpc.method` and the `trace_id` from the caller's
  `traceparent`. Secrets are never logged: `Config`, `KeyStore` and the service
  print key ids or a key count in `Debug`.
- **Metrics** at `:OPS_PORT/metrics`: `tropis_rpc_server_requests_total` and
  `tropis_rpc_server_duration_seconds` by `service`, `method` and gRPC `code`
  (the backend's RED names and labels; shed, timed-out and panicked calls
  included), and `tropis_signing_verify_total` by `reason`.

## Run

```bash
# Local (needs protoc: brew install protobuf / apt install protobuf-compiler)
API_KEYS='{"svc-test":"test-secret-material-for-hmac-vector"}' \
  SERVICE_TOKEN=dev-only-service-token-change-me-32chars SHUTDOWN_DELAY_MS=0 \
  cargo run -p signing

# Docker (context = repo root, it needs proto/ and the workspace manifests)
docker build -f services/rust/signing/Dockerfile -t signing .
docker run -e API_KEYS='{"svc-test":"secret"}' \
  -e SERVICE_TOKEN=dev-only-service-token-change-me-32chars -p 50052:50052 signing

# Compose (signing profile): dev API_KEYS and SERVICE_TOKEN from
# apps/backend/.env.example unless set in the shell; /metrics on host port 9465;
# spans exported when SIGNING_OTLP_ENDPOINT is set (e.g. http://otel-collector:4318
# with the observability profile up)
docker compose -f infra/docker/docker-compose.yml --profile signing up -d signing
```

## Call it

```bash
grpcurl -plaintext -import-path proto -proto signing/v1/signing.proto \
  -H 'x-service-token: dev-only-service-token-change-me-32chars' \
  -d '{"method":"POST","path":"/api/v1/track/secure","timestamp":"1700000000",
       "nonce":"7f9c24e5-1c4b-4c8a-9d3e-2f6a8b1c0d5e",
       "body":"eyJldmVudHMiOlt7ImV2ZW50TmFtZSI6ImJ1dHRvbl9jbGljayJ9XX0=",
       "keyId":"svc-test"}' \
  localhost:50052 tropis.signing.v1.SigningService/ComputeSignature

# Health (standard grpc.health.v1, probed by compose/k8s). The server does
# not expose reflection, so use grpc-health-probe (or grpcurl with the
# upstream grpc-proto health.proto):
grpc-health-probe -addr localhost:50052
```

## Contract compatibility

The proto in `proto/signing/v1/signing.proto` is the single source of truth.
`buf lint` / `buf breaking` gate changes in CI; `make proto` regenerates the
backend's TypeScript types (`apps/backend/src/gen/signing/`; the browser SDK
excludes this package), and `build.rs` recompiles the same file into Rust at
build time — both sides always derive from the identical contract.

## Develop

Build, test and lint from the repo root:
[services/README.md → Rust workspace](../../README.md#rust-workspace).
