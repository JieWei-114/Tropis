# services/ — polyglot services

Code outside the pnpm toolchain, one folder per runtime, `services/<runtime>/`.
A runtime folder owns its toolchain, build, packaging and CI job, and hosts any
number of services or jobs written for it.

| Runtime            | Holds                                                                                                                           | Build                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| [`rust/`](rust/)   | Rust gRPC services, one crate per service: [`keys/`](rust/keys/); `contracts-events/`, the event types generated from the proto | Root Cargo workspace (`services/rust/*`)    |
| [`flink/`](flink/) | Flink jobs, one class per job in `jobs/`: `PulsarToClickHouseJob`, `TrackingToLakeJob`, `OutboxToLakeJob`                       | One Maven project, one fat JAR for all jobs |

When to add one: **almost never — profile first.** The decision table lives in
[docs/tech-decisions.md → Rust vs TypeScript](../docs/tech-decisions.md#rust-vs-typescript).
Placement, the proto-only contract, naming and the Rust service anatomy:
[docs/project-structure.md](../docs/project-structure.md#services--polyglot-services).

## Adding a service — checklist

1. **Contract first.** Define `proto/<domain>/v1/<domain>.proto`; it must pass
   `buf lint`. The proto is the only interface the rest of the system sees.
2. **Create it in its runtime folder** following the anatomy in
   [docs/project-structure.md](../docs/project-structure.md). Rust: copy
   `rust/keys/` (the reference implementation) to `rust/<service>/` and
   rename the crate; the workspace picks it up through `services/rust/*`.
   Flink: add a job class in `flink/src/main/java/dev/tropis/flink/jobs/` and
   submit it with `JOB=<class>`. A service that reads the event bus uses the
   event contracts generated from `proto/events/v1`: Rust depends on
   `rust/contracts-events`, Java gets the classes from the Flink build's
   protobuf plugin. A Rust crate added under `rust/` is a workspace member,
   so `rust/keys/Dockerfile` copies its manifest too (the shared
   `Cargo.lock` must resolve as it is). A first service on a new runtime creates
   `services/<runtime>/` with that runtime's toolchain config inside it, or
   at the repo root when the toolchain needs a workspace root (as Cargo does).
3. **Be a standard citizen** — `rust/keys/` does each of these; copy it:
   - `grpc.health.v1` health service (probed by compose/k8s), outside every
     limit below;
   - **two-stage graceful shutdown** on SIGTERM/SIGINT, the
     same policy as the backend roles: health NOT_SERVING first while still serving
     for a load-balancer delay (≥ 10 s by default), then stop accepting and
     drain in-flight calls within a bound at least the request timeout, then
     close clients, then flush telemetry last; plus a SIGTERM test against the
     real binary (`rust/keys/tests/shutdown_test.rs`);
   - **caller authentication** on every RPC that is not public by design
     (`x-service-token`, constant-time compare); a service only backends call
     is excluded from the browser SDK's codegen (`buf.gen.yaml`);
   - **request hardening**: per-call timeout, concurrency limit with load
     shedding, panic → `INTERNAL`, message size limit, HTTP/2 keepalive and a
     maximum connection age;
   - **observability**: JSON logs to stdout with one line per call and per
     rejected decision, carrying the caller's W3C `trace_id`; OTel spans
     exported over OTLP when configured; RED metrics with the backend's names
     (`tropis_rpc_server_*`, labels `service`, `method`, `code`) on an ops
     port no ingress routes;
   - **config** from the environment (secrets injected by the platform from
     Vault); fail fast on a missing or invalid value with an error naming the
     key and its shape, no default for a secret, and a hand-written `Debug`
     that never prints one;
   - **Dockerfile**: multi-stage, `--locked` build, base images pinned by
     digest (add the directory to `.github/dependabot.yml`), a distroless or
     shell-less runtime running as non-root;
   - **Kubernetes manifest** before it is deployed: a Deployment with distinct
     readiness and liveness probes, `preStop` sleep ≥ 10 s,
     `terminationGracePeriodSeconds` ≥ preStop + shutdown delay + drain + 5 s,
     a `securityContext` that meets the namespace's Pod Security level, a
     PodDisruptionBudget, a NetworkPolicy admitting only its callers, and the
     scrape annotations for its ops port.
4. **Wire it up:** a compose profile named after the service in
   `infra/docker/docker-compose.yml`, CI job (or workspace membership for
   Rust — the `rust` job already covers all members), an `up-<profile>`
   Makefile target.
5. **Document:** add an entry to `docs/tech-decisions.md` explaining why this
   couldn't be TypeScript.

## Rust workspace

Rust services are members of the Cargo workspace rooted at the repo root
([`Cargo.toml`](../Cargo.toml), one `rustfmt.toml`, one `Cargo.lock` and
`target/`); `apps/desktop/src-tauri` is excluded and keeps its own workspace.
Run everything from the repo root:

```bash
cargo build --workspace                                  # build everything
cargo test  --workspace                                  # unit + integration tests
cargo fmt --check                                        # formatting (CI-enforced)
cargo clippy --workspace --all-targets -- -D warnings    # lint (CI-enforced)
cargo run -p keys                                     # run one service locally
make rust-build / make rust-test
docker compose -f infra/docker/docker-compose.yml --profile keys up -d
```

## Flink jobs

[`flink/`](flink/) is one Maven project; its fat JAR carries every job and runs
on the Flink cluster from the `stream` compose profile (the `lakehouse` profile
starts it too). A job is selected at
submit time with `JOB=<class in jobs/>` (default `PulsarToClickHouseJob`) and
`ARGS=<program args>` (default: that job's environment, Pulsar and ClickHouse settings):

```bash
make up-stream                                  # Flink jobmanager + taskmanager
make -C services/flink submit                   # build the JAR, submit PulsarToClickHouseJob
make -C services/flink submit JOB=<Class> ARGS='…'  # submit another job from the same JAR
bash services/flink/submit-job.sh               # same, without local Maven (falls back to Docker)
```

`PulsarToClickHouseJob` writes `logs.analytics_events_v2`, the table the console reads, so it
runs only when the backend has `STREAM_ENGINE=flink`; every parameter is required
(`JobConfig`), and `make -C services/flink test` runs its unit and MiniCluster
tests. The rule is in
[docs/tech-decisions.md](../docs/tech-decisions.md#stream-processing-flink).
