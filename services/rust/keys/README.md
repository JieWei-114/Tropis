# keys (Rust gRPC service)

`tropis.keys.internal.v1.KeysService` — the one holder of the system's private
keys, for a backend that runs with `KEYS_ADAPTER=native`. A caller asks for an
operation and never receives one of these keys. Why it is a separate service:
[docs/tech-decisions.md → Private keys](../../../docs/tech-decisions.md#private-keys).

## What it does

- `SignAccessToken` — a JWT (EdDSA over Ed25519) built here from typed claims, at most 7 days long. It never signs bytes the caller chose.
- `TagHmac` / `VerifyHmac` — HMAC-SHA256 tags for refresh tokens and the OAuth state, each purpose with its own derived key (HKDF). During a rotation the previous key still verifies.
- `VerifySignature` — a partner's request signature ([docs/api-conventions.md](../../../docs/api-conventions.md), § Request signing): timestamp window ±300 s, then a constant-time compare with the key's secret, which the caller sends sealed as the registry stores it. Returns `valid` and `reason` (`OK | SIGNATURE_EXPIRED | API_KEY_UNKNOWN | SIGNATURE_INVALID`). There is no method to sign one.
- `IssueApiKeySecret` — a new partner secret, in the clear for the partner and sealed for the registry (AES-256-GCM, bound to its tenant and key id). There is no method to open one.
- `CreateDataKey`, `OpenDataKey` — a key of its own for one person's data, which the backend stores wrapped. The backend encrypts with it and forgets it; deleting the wrapped key makes the data unreadable for good. `OpenDataKey` answers a key the previous seal key wrapped together with its new wrapping.

Every call must carry `x-service-token` (constant-time compare). Each token
opens only the methods of who holds it:

| Token                | Held by                            | May call                                                                                                                     |
| -------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `KEYS_SERVICE_TOKEN` | public role                        | `SignAccessToken`, `TagHmac`, `VerifyHmac`, `VerifySignature`                                                                |
| `KEYS_ADMIN_TOKEN`   | admin role                         | `IssueApiKeySecret`, `CreateDataKey`, `OpenDataKey`, `VerifySignature`                                                       |
| `KEYS_DATA_TOKEN`    | every role that reads user records | `CreateDataKey`, `OpenDataKey`, for user records only: they are wrapped by `USER_DATA_KEY`, all others by `API_KEY_SEAL_KEY` |

Anything else answers `PERMISSION_DENIED` with ErrorInfo `FORBIDDEN`. Whoever
holds `KEYS_SERVICE_TOKEN` can open a session as anyone, so it is neither the
admin role's nor the `SERVICE_TOKEN` internal callers share. Health needs no
token.

Tokens and tags are identical to the backend's local adapter:
`apps/backend/test/conformance/keys.conformance.spec.ts` runs one suite against
both. The request-signing vector (`testdata/signing/vector.json`) is shared
with the backend and the SDK.

**Deliberately NOT here:** nonce replay dedup (the backend's signature guard
claims each nonce through its `DEDUP` port), token verification (public keys,
so every process does it itself) and password hashing (no key involved). The
service is stateless and horizontally scalable.

## Layout

The reference implementation of the Rust service anatomy
([docs/project-structure.md → Rust service anatomy](../../../docs/project-structure.md#rust-service-anatomy)),
a member of the root Cargo workspace.

## Configuration

Secrets come from the environment, injected by the platform (Kubernetes: the
Secret External Secrets Operator syncs from Vault; compose: the dev defaults).
The service never reads Vault itself, and no secret has a default: a missing or
malformed one stops startup with an error naming the key and its shape.

| Env var                        | Default                 | Meaning                                                                                                                                                                     |
| ------------------------------ | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `JWT_PRIVATE_KEY`              | (required)              | Signs access tokens: 32 random bytes in base64url (`make auth-keys` prints a set). Verifiers list its public half in `JWT_PUBLIC_KEYS`                                      |
| `AUTH_HMAC_KEY`                | (required)              | Master key of the HMAC tags, at least 32 characters                                                                                                                         |
| `AUTH_HMAC_KEY_PREVIOUS`       | unset                   | The one before the last rotation, while its refresh tokens live                                                                                                             |
| `API_KEY_SEAL_KEY`             | (required)              | Seals partner API key secrets: 32 random bytes in base64url (`make auth-keys`)                                                                                              |
| `API_KEY_SEAL_KEY_PREVIOUS`    | unset                   | The one before the last rotation: opens what it sealed                                                                                                                      |
| `USER_DATA_KEY`                | (required)              | Wraps the key each user record is encrypted with: 32 random bytes in base64url (`make auth-keys`)                                                                           |
| `USER_DATA_KEY_PREVIOUS`       | unset                   | The one before the last rotation: opens what it wrapped                                                                                                                     |
| `KEYS_SERVICE_TOKEN`           | (required)              | At least 32 characters; the `x-service-token` of the public role                                                                                                            |
| `KEYS_ADMIN_TOKEN`             | (required)              | The same for the admin role                                                                                                                                                 |
| `KEYS_DATA_TOKEN`              | (required)              | The same for the roles that read user records; the three must differ                                                                                                        |
| `GRPC_PORT`                    | `50052`                 | gRPC listen port                                                                                                                                                            |
| `OPS_PORT`                     | `9464`                  | `GET /metrics` (Prometheus) and `GET /ready` (the readiness probe); never routed by an ingress                                                                              |
| `MTLS_DIR`                     | unset                   | A directory with `tls.crt`, `tls.key` and `ca.crt`: the gRPC port then speaks TLS only, to callers with a certificate of that CA. Unset is plaintext, for local development |
| `SHUTDOWN_DELAY_MS`            | `10000`                 | After SIGTERM, how long health reports NOT_SERVING while calls are still answered, so load balancers stop routing here first                                                |
| `DRAIN_TIMEOUT_MS`             | `10000`                 | Then, the longest in-flight calls may take once accepting stopped; at least the 5 s request timeout                                                                         |
| `OTEL_EXPORTER_OTLP_ENDPOINT`  | unset                   | OTLP/HTTP base URL (`/v1/traces` is appended), plain HTTP to the collector; unset exports nothing. `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` takes the full URL instead          |
| `OTEL_SERVICE_NAME`            | `tropis-keys`           | Service name on exported spans                                                                                                                                              |
| `OTEL_TRACES_SAMPLER` / `_ARG` | parent-based, always on | Standard OpenTelemetry sampler variables                                                                                                                                    |
| `RUST_LOG`                     | `info`                  | Log filter (JSON logs to stdout)                                                                                                                                            |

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
- **Logs**: one line per decision (`access token signed` with user, tenant and
  token id, and `signature verified` at info; a rejected signature, tag, request
  or caller token at warn, with the reason), each carrying the call's span with
  `rpc.service`, `rpc.method` and the `trace_id` from the caller's
  `traceparent`. Secrets are never logged: `Debug` of anything that
  holds a key prints key ids only.
- **Metrics** at `:OPS_PORT/metrics`: `tropis_rpc_server_requests_total` and
  `tropis_rpc_server_duration_seconds` by `service`, `method` and gRPC `code`
  (the backend's RED names and labels; shed, timed-out and panicked calls
  included), and `tropis_keys_signature_verify_total` by `reason`.

## Run

```bash
# Local (needs protoc: brew install protobuf / apt install protobuf-compiler),
# with a fresh set of keys:
env $(make -s auth-keys) SHUTDOWN_DELAY_MS=0 \
  KEYS_SERVICE_TOKEN=dev-only-keys-service-token-change-me \
  KEYS_ADMIN_TOKEN=dev-only-keys-admin-token-change-me \
  KEYS_DATA_TOKEN=dev-only-keys-data-token-change-me-32 \
  cargo run -p keys

# Compose (keys profile): the backend's development keys unless set in the
# shell; /metrics on host port 9465; spans exported when KEYS_OTLP_ENDPOINT is set (e.g.
# http://otel-collector:4318 with the observability profile up)
make up-keys

# Image alone (context = repo root, it needs proto/ and the workspace manifests)
docker build -f services/rust/keys/Dockerfile -t keys .
```

Then start the backend with `KEYS_ADAPTER=native`.

## Call it

```bash
grpcurl -plaintext -import-path proto -proto keys/internal/v1/keys.proto \
  -H 'x-service-token: dev-only-keys-service-token-change-me' \
  -d '{"purpose":"HMAC_PURPOSE_OAUTH_STATE","data":"hello"}' \
  localhost:50052 tropis.keys.internal.v1.KeysService/TagHmac

# Health (standard grpc.health.v1; Kubernetes asks GET /ready on OPS_PORT, since
# its gRPC probe speaks no TLS). The server does
# not expose reflection, so use grpc-health-probe (or grpcurl with the
# upstream grpc-proto health.proto):
grpc-health-probe -addr localhost:50052
```

## Contract compatibility

The proto in `proto/keys/internal/v1/keys.proto` is the single source of truth.
`buf lint` / `buf breaking` gate changes in CI; `make proto` regenerates the
backend's TypeScript types (`apps/backend/src/gen/keys/`; the browser SDK
excludes this package), and `build.rs` recompiles the same file into Rust at
build time — both sides always derive from the identical contract.

## Develop

Build, test and lint from the repo root:
[services/README.md → Rust workspace](../../README.md#rust-workspace).
