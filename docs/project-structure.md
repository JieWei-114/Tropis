# Project Structure

Where everything goes, and why. For how the parts talk to each other at
runtime, see [architecture.md](architecture.md); for local setup and commands,
see [development.md](development.md).

## Monorepo layout

```
.
├── apps/                  Runnable TS-family applications (pnpm workspace)
│   ├── backend/           NestJS API — RPC-first (Connect) + REST + WS
│   │   └── src/           kernel/ (depends on nothing) · infrastructure/ (ways out)
│   │                      · transport/ (ways in) · common/ (cross-cutting) · foundation/
│   │                      · features/ (product features) · roles/ (entry points) · config/
│   ├── frontend/
│   │   ├── helm/          helm (the console) — React + Vite SPA (CSR, not indexed),
│   │   │                  also packaged by the Capacitor mobile shells
│   │   └── harbor/        Public site — Next.js App Router (ISR/SSR, two languages, SEO)
│   └── desktop/           Tauri desktop shell (zero business logic)
├── packages/              Importable libraries shared across apps
│   ├── shared/            @tropis/shared — cross-app types, header and event names
│   ├── contracts-events/  @tropis/contracts-events — the event-bus contracts
│   ├── contracts-errors/  @tropis/contracts-errors — the error catalog
│   ├── design-tokens/     @tropis/design-tokens — colours and shadows both frontends use
│   └── sdk/               @tropis/sdk — typed client (Connect RPC, REST, realtime,
│                          tracking, request signing; generated types in src/gen/)
├── proto/                 The contracts — <domain>/v1/*.proto (+ <domain>/{admin,internal}/v1/),
│                          buf-governed, language-neutral source of truth for every API
├── services/              Non-Node code by runtime — services/<runtime>/ (rust/, flink/),
│                          each hosting many services/jobs; plug in via proto/ only
├── data/                  The data platform by layer: table contracts, catalog, Debezium, Trino, dbt,
│                          Spark, Airflow, Superset — each with its manifests; k8s/ puts them together
├── e2e/                   Playwright browser E2E suite (@tropis/e2e, black-box, full stack)
├── load/                  k6 load scenarios (black-box, performance)
├── devtools/              Local CLI tools that poke the running stack
│                          (@tropis/devtools — seed, realtime-listen, outbox-status, sdk-repl, …)
├── infra/                 docker-compose, k8s (base + components + overlays), otel,
│                          prometheus/grafana, vault, temporal, clickhouse, postgres,
│                          pulsar, argocd, backup, kind (the local cluster), policy
│                          (rules every workload manifest must meet)
├── testdata/              Test vectors several languages share (request signing, REST)
├── docs/                  Foundation documentation
├── .github/               CI workflows, issue/PR templates, release automation
├── Makefile               Developer entrypoints — `make help`
├── buf.yaml               Proto lint/breaking-change gate
├── buf.gen.yaml           Codegen from proto/: the SDK (public and admin tiers), the backend, the events
├── buf.gen.openapi.yaml   Codegen of the partner OpenAPI (docs/api)
└── Cargo.toml             Cargo workspace for the Rust services (Cargo.lock, rustfmt.toml)
```

pnpm workspace members are `apps/*`, `apps/frontend/*`, `packages/*`, `e2e` and
`devtools` (`pnpm-workspace.yaml`). `services/` and `apps/desktop/src-tauri/`
carry their own toolchains. Local CLI dev tools go in `devtools/`, never inside an
app, so apps ship no dev-only code.

## Foundation and features

The backend is split into what every product needs and what one product adds:

| Tier               | Folder                             | What it is                                                                                                                                  |
| ------------------ | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Kernel             | `apps/backend/src/kernel/`         | Tenant context, keyspace, errors, logging, metrics, redaction, credential ports: imports nothing else in `src/`                             |
| Capabilities       | `apps/backend/src/infrastructure/` | The ways out: one port per capability (cache, messaging, jobs, workflow, …) with its adapters; technology lives only here                   |
| Transports         | `apps/backend/src/transport/`      | The ways in: the RPC server (`rpc/`), the HTTP guards, filters and access decorators (`http/`), the event stream and presence (`realtime/`) |
| Cross-cutting      | `apps/backend/src/common/`         | Services that need infrastructure but are no business unit: the audit trail                                                                 |
| Foundation modules | `apps/backend/src/foundation/`     | `identity`, `auth`, `api-keys`, `user`, `user-directory`, `onboarding`, `tenant`, `health`, `notification`, `ops`: every product runs them  |
| Product features   | `apps/backend/src/features/`       | `analytics`, `tracking`, `points`, `membership-graph`, `metrics-export`: optional, removable, extractable                                   |
| Composition        | `apps/backend/src/roles/`          | One root module per role (the roles and what each serves: `apps/backend/roles.json`); enabling a feature is importing it here               |

Each tier depends only on the tiers above it in this table (the kernel on
nothing; infrastructure on the kernel only; transports never on business
code), and a feature never depends on another feature (enforced,
[Enforcement](#enforcement-dependency-cruiser)). Each layer's folder has a
README with what belongs there and what it may import.
The foundation never names a feature: a feature plugs in by registering
with the foundation — its queues (`JobsModule.forFeature`), its workflows
(`WorkflowModule.forFeature`, `WorkflowWorkerModule.forFeature`), its
authorization resource (`@Authorize('<resource>', …)` plus the policy in
`apps/backend/policy/authz.rego`), its metrics (metric providers in its own module) —
so the foundation boots and passes its tests with every feature removed.

A feature reaches a foundation module only through that module's public
surface: its `*.module.ts` files and its `services/`, `constants/`,
`interfaces/` and `dto/`. An event two units share (the user events the
membership graph projects) is a contract in `proto/events/v1`, read through
`@tropis/contracts-events`, not an import of the publisher.

## Feature documentation

Two kinds of documentation exist, and each has one owner.

**Foundation documentation** is the set of docs under `docs/` plus the root docs
([README](../README.md), [AGENTS](../AGENTS.md), [CONTRIBUTING](../CONTRIBUTING.md),
[SECURITY](../SECURITY.md)). It describes the foundation as it is. When the
foundation changes, the doc that owns that part is updated in the same change —
otherwise the docs drift from the code and stop being trusted.

**Product features** are documented here, one entry per feature, with fixed
headings: what it owns, how to remove it, and the coupling that removal
still has to touch. Behaviour and rules of a feature live in the doc that
owns the topic (the analytics pipeline in [architecture.md](architecture.md),
tracking events in [tracking-plan.md](tracking-plan.md)). An entry is updated
in the same change as the feature and describes the current state only. A
**temporary feature** (for example a promotion campaign) also states its end
date and teardown in its entry, so it is removed when it ends instead of
accumulating.

| Scope                 | What it is                                                                                 | Why                                                                                                                                                                                                                        |
| --------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Feature** (default) | One folder under `src/features/`; depends only on the foundation, never on another feature | Every feature starts isolated, so it can be removed or extracted without untangling it                                                                                                                                     |
| **Temporary feature** | A feature whose entry below also states its **end date** and the **teardown steps**        | It is removed when it ends instead of accumulating                                                                                                                                                                         |
| **Package**           | Only when a second repository needs the feature: it moves to `packages/` and is published  | Same reason as the [three-tier placement rule](#three-tier-placement-rule-enums--types--utils--constants): promote on the second real consumer. Because a feature is already isolated, extraction is a move, not a rewrite |

Two rules for working on a feature:

- **Contracts first.** A feature that adds or changes a proto RPC, REST
  endpoint, event payload or DB schema gets that contract reviewed (in its issue
  or a draft PR) before the implementation, because once merged a contract is
  add-only (`buf breaking`,
  [api-conventions.md](api-conventions.md#versioning-and-compatibility)).
- **Read before changing.** Before changing a feature, read its entry below and
  the doc sections it links, because they record intent the code cannot show.

**Enabling** a feature is importing its NestJS modules in the role roots that
run them (`apps/backend/src/roles/<role>/<role>.module.ts`: the `-api` module
in public, `-admin` in admin, `-internal` in internal, `-worker` in the worker's profile that runs it, `-schedule` in
scheduler) and adding its page to helm: `pages/<name>.route.ts`, an entry in
`app/preload.ts` and `app/routes.tsx`, a link in `app/Shell.tsx`.
**Removing** it is the steps in its entry.

### `analytics`

Product analytics events: `AnalyticsService` RPC (create, stats, recent,
per-minute counts), written through the outbox, projected into OLAP by
`AnalyticsProcessor` (or the Flink job), pushed live to the console.

- **Owns:** Mongo collection `eventlogs` (indexes built by
  `migrations/mongo/0004-event-log-indexes.ts`); outbox topic `analytics-events`
  (type `analytics.event.recorded`); ClickHouse `logs.analytics_events_v2` and
  `logs.analytics_minutely_v2_agg`; keys (capability:module:name)
  `cache:analytics:stats`, `dedup:analytics:event-seen`; subscriptions `analytics-processor-sub`,
  `analytics-user-erasure-sub`;
  authorization resource `analytics`.
- **Remove:** delete `apps/backend/src/features/analytics/` and
  `test/integration/features/analytics/`; delete
  `AnalyticsApiModule` from `roles/public/public.module.ts` and
  `AnalyticsWorkerModule` from `roles/worker/worker.module.ts`; delete
  `proto/analytics/` and run `make proto` (drops `src/gen/analytics` and the
  SDK client) (the records of its migrations
  can stay); remove the analytics calls from `packages/sdk/src/api.ts`, and
  helm `features/analytics/`, `pages/AnalyticsPage.tsx`, `pages/EventsPage.tsx`
  and their routes; then
  the data: the Mongo
  collection, the ClickHouse tables (`migrations/clickhouse/`)
  and the Pulsar topic.
- **Remaining coupling:** `ANALYTICS_EVENT_TYPES` in `@tropis/shared` (helm and
  the SDK consume it) and `EVENT_TYPES.ANALYTICS_EVENT_RECORDED` in
  `@tropis/contracts-events`; the `analytics` resource in `apps/backend/policy/authz.rego` (shared
  with tracking insights); `STREAM_ENGINE` and the Flink job
  (`services/flink/`), which consume this topic; the `tracking-analytics`
  Grafana dashboard; `devtools/src/seed.ts`; the e2e analytics spec.

### `tracking`

User-behavior instrumentation: REST ingest `POST /api/v1/track` (and the
signed `/api/v1/track/secure`), published directly to the broker, written to
OLAP by `TrackingProcessor`; `TrackingService/GetInsights` reads it.

- **Owns:** topic `tracking-events` (type `tracking.batch.received`);
  ClickHouse `logs.user_behavior_v2`; keys `dedup:tracking:event-written`,
  `cache:tracking:insights`; subscriptions `tracking-processor-sub`,
  `tracking-user-erasure-sub`;
  metric `tropis_tracking_duplicate_events_dropped_total`.
- **Remove:** delete `apps/backend/src/features/tracking/` and
  `test/integration/features/tracking/`; delete
  `TrackingApiModule` from `roles/public/public.module.ts` and
  `TrackingWorkerModule` from `roles/worker/worker.module.ts`; delete
  `proto/tracking/` and run `make proto`; remove the insights call from
  `packages/sdk/src/api.ts`, the tracker (`packages/sdk/src/tracking/`, helm
  `lib/tracking.ts` and its calls) and helm `features/tracking/` with its use
  in `pages/AnalyticsPage.tsx`; then the ClickHouse table (`apps/backend/src/features/tracking/migrations/clickhouse/`) and the topic.
- **Remaining coupling:** `TRACKING_EVENTS` in `@tropis/shared` and
  [tracking-plan.md](tracking-plan.md); it authorizes insights against the
  `analytics` resource; the `tracking-analytics` Grafana dashboard;
  `devtools/src/lib/demo-visits.ts` and its call in `seed.ts`; the
  signed tier (`SignatureGuard`, `foundation/api-keys/`) stays foundation.

### `points`

A points ledger per person: an admin gives and takes points, undoes an entry
and looks up the balance on any past day (`PointsAdminService`, the console's
Points page). It is the one event-sourced part of the backend; why, and when
to do the same: [tech-decisions.md](tech-decisions.md#event-sourcing-points-only).

- **Owns:** Mongo collections `points_events`, `points_snapshots` and
  `points_keys` (indexes built by `migrations/mongo/0009-points-ledger.ts`);
  subscription `points-user-erasure-sub` on `user-events`; authorization
  resource `points`.
- **Remove:** delete `apps/backend/src/features/points/` and
  `test/integration/features/points/`; delete `PointsAdminModule` from
  `roles/admin/admin.module.ts` and `PointsWorkerModule` from
  `roles/worker/worker.module.ts`; delete `proto/points/`, its lines in
  `buf.gen.yaml` and `buf.gen.openapi.yaml`, and run `make proto`; delete the
  `points` grants from `apps/backend/policy/authz.rego` (`make policy`); remove
  the points calls from `packages/sdk/src/admin.ts`, its client and its mock,
  and helm `features/points/`, `pages/PointsPage.tsx`, its route and its
  strings; then the data: the three collections and the subscription.
- **Remaining coupling:** the data keys capability (`DATA_KEYS`,
  `infrastructure/crypto/`), whose first user it is;
  `config/data-owners.ts`; `devtools/src/seed.ts`; the e2e page lists.

### `metrics-export`

One product metric over a period as a CSV file: an admin asks
(`MetricsAdminService`), the worker reads the lake's gold tables through
`WAREHOUSE` and writes the file to object storage, and the admin gets a signed
link. An export and its file are kept 7 days. With `WAREHOUSE_ADAPTER=disabled`
or `OBJECTS_ADAPTER=disabled` `GetStack` says so, and the console shows a line
instead of the form.

- **Owns:** Mongo collection `metrics_exports` (indexes built by
  `migrations/mongo/0010-metrics-exports.ts`); queue `metrics-export`; objects
  under `metrics-exports/`; the action `analytics:export`.
- **Remove:** delete `apps/backend/src/features/metrics-export/` and
  `test/integration/features/metrics-export/`; delete
  `MetricsExportAdminModule` from `roles/admin/admin.module.ts` and
  `MetricsExportWorkerModule` from `roles/worker/worker.module.ts`; delete
  `proto/metrics/`, its lines in `buf.gen.yaml` and `buf.gen.openapi.yaml`, and
  run `make proto`; delete `export` from `apps/backend/policy/authz.rego`
  (`make policy`); remove the export calls from `packages/sdk/src/admin.ts`, its
  client and its mock, and helm's `MetricsExport.tsx`, `useExportView.ts` and
  their use in `pages/AnalyticsPage.tsx`; then the collection and the objects.
- **Remaining coupling:** the warehouse capability
  (`infrastructure/warehouse/`), which nothing else uses;
  `config/data-owners.ts`.

### `membership-graph`

Who invited whom. Projects user events into the graph capability:
`(User)-[:MEMBER_OF]->(Tenant)` and `(User)-[:INVITED]->(User)`, queried
through `MembershipGraphService`. The console asks
`tropis.membership.admin.v1.MembershipAdminService` (permission
`membership:read`) and shows it on the Users page.
Off unless `GRAPH_ADAPTER=neo4j`; the service then answers
`available: false` and the console says so.

- **Owns:** graph labels `User`, `Tenant` and relationships `MEMBER_OF`,
  `INVITED`; key `dedup:membership-graph:event-seen`; subscription
  `membership-graph-sub` on `user-events`; the read model `membership-graph`
  ([rebuilding](architecture.md#rebuilding-a-read-model)).
- **Remove:** delete `apps/backend/src/features/membership-graph/`; delete
  `MembershipGraphWorkerModule` and `MembershipGraphRebuildModule` from
  `roles/worker/worker.module.ts` and
  `MembershipGraphAdminModule` from `roles/admin/admin.module.ts`; delete
  `membership-graph` from `REBUILDABLE_PROJECTIONS`
  (`foundation/user/constants/user-effects.constants.ts`), the policy's
  `membership` and `proto/membership/`; the two methods in
  `packages/sdk/src/admin.ts` and their mock; `Invitations.tsx` and its uses
  in the console's Users page; `infra/k8s/components/neo4j/`; delete
  `test/integration/features/membership-graph/`; then the graph
  data and the subscription (`pulsar-admin topics unsubscribe … -s
membership-graph-sub`).
- **Remaining coupling:** none in code; it reads the shared user events
  contract.

## `services/` — polyglot services

Non-Node code lives here, **one folder per runtime** (`services/rust/`,
`services/flink/`); each runtime folder owns its toolchain (Cargo, Maven),
build, packaging and CI job, and hosts many services or jobs. They are not pnpm
workspace packages. The contract with the rest of the system is always a proto in `proto/`
(buf-linted, `buf breaking`-gated), transported over gRPC or Pulsar; nothing
imports across the language boundary. When to add one (almost never — profile
first): [tech-decisions.md → Rust vs TypeScript](tech-decisions.md#rust-vs-typescript).
The add-a-service checklist and the Rust workspace commands live in
[services/README.md](../services/README.md).

A **service** is a deployable unit; a **feature** of an existing service is a
module inside its `domain/` (signature verification is `domain/signature.rs`
of the keys service). A new feature of an existing domain never becomes a
new service.

`services/` is organised **per runtime**, unlike `src/infrastructure/` in the
backend, which is organised per capability. The difference is deliberate: in
the backend the capability is what stays (cache, messaging) and the technology
behind it is an adapter that can be swapped; here the runtime is what stays,
and it carries many unrelated features (a Rust service for keys, another for
image processing; one Flink job for analytics, another for fraud scoring).
Naming the folder after one feature would tie the runtime's toolchain, CI job
and build to that feature. So the path is `services/<runtime>/<service>/`, and
each service inside is an independently deployable unit (own Dockerfile or job
entry, own compose entry). Rust services are members of the **Cargo
workspace** rooted at the repo root: `Cargo.toml` lists `services/rust/*`, so a
new crate joins without editing it, and carries the shared dependency versions
(`[workspace.dependencies]`) and the release profile, with one `rustfmt.toml`,
a single `Cargo.lock` and `target/` at the repo root. Flink jobs share one
Maven project and one fat JAR; each job is a class in `jobs/`, selected at
submit time. Each service keeps its **own Dockerfile** (a service is the
deployable unit — it builds, deploys and scales independently; the image builds
only its crate via `cargo build --release -p <crate>`).

- `services/rust/keys/` — Rust gRPC service holding the private keys
  (`tropis.keys.internal.v1`, contract `proto/keys/internal/v1/keys.proto`);
  the reference implementation for the pattern.
- `services/rust/contracts-events/` — a library, not a service: the event types
  generated from `proto/events/v1`, for a Rust service that reads the event bus.
- `services/flink/` — Java (Maven) Flink jobs; `jobs/PulsarToClickHouseJob`
  streams `analytics-events` from Pulsar into ClickHouse;
  `TrackingToLakeJob` and `OutboxToLakeJob` write the lake's bronze tables.

## Rust service anatomy

Every Rust service under `services/rust/<name>/` follows this layout — the
polyglot mirror of the backend module anatomy. **Copy `services/rust/keys/`
as the template for a new Rust service.**

```
Cargo.toml                   # Repo root: workspace members, shared dep versions, release profile
rustfmt.toml                 # Workspace-level formatting (anchor for `cargo fmt --check`)
Cargo.lock                   # Single lockfile (single target/ too — gitignored)
services/rust/<name>/
├── Cargo.toml               # Workspace member — inherits edition/license/deps
│                            # via `{ workspace = true }`. NOT a pnpm package.
├── build.rs                 # Compiles the shared contract from proto/ (tonic-prost-build)
├── Dockerfile               # Multi-stage; build context = repo root (needs proto/
│                            # + the workspace manifests); builds only this crate (-p)
├── README.md
├── src/
│   ├── main.rs              # Bootstrap ONLY: telemetry, config, listeners,
│   │                        # signals, shutdown order (drain, then flush
│   │                        # telemetry last). No logic — mirrors backend main.ts.
│   ├── lib.rs               # Module wiring + generated `pb` types; declares the
│   │                        # layer visibility (see enforcement below).
│   ├── config.rs            # Env parsing + validation into a typed struct.
│   │                        # Fail fast with a message naming the key and its
│   │                        # shape; no default for a secret — mirrors the
│   │                        # backend's Joi env validation (src/config/).
│   │                        # Hand-written `Debug`: secrets never print.
│   ├── server.rs            # The tonic server (health, caller auth, hardening,
│   │                        # message limit, keepalive, connection age) and the
│   │                        # two-stage drain; shared by main.rs and the tests.
│   ├── observability.rs     # JSON logs, OTel (W3C traceparent, OTLP when
│   │                        # configured), RED metrics on the ops port.
│   ├── error.rs             # Domain error enum + `From<DomainError> for tonic::Status`
│   │                        # — ONE place maps errors → catalog code, status
│   │                        # and ErrorInfo; mirrors the backend's exception
│   │                        # filters.
│   ├── grpc/                # Transport layer — mirrors backend controllers/:
│   │   ├── mod.rs           # THIN. Decode request → call domain → encode
│   │   ├── <feature>.rs     # response. No business logic.
│   │   ├── auth.rs          # Caller identity (x-service-token), health exempt.
│   │   └── hardening.rs     # Per-call layer: trace span, load shed +
│   │                        # concurrency limit, timeout, panic → INTERNAL,
│   │                        # RED metrics; health stays outside it.
│   ├── domain/              # Business logic — mirrors backend services/:
│   │   ├── mod.rs           # PURE where possible (no IO), fully unit-tested.
│   │   └── <feature>.rs     # No tonic/prost types anywhere in here.
│   └── infra/               # External clients (redis/db/brokers) — mirrors
│       └── mod.rs           # backend infrastructure/: one client per system,
│                            # behind a trait so domain/ depends on the
│                            # abstraction. Keep the module (with a doc comment)
│                            # even when empty, as keys does.
└── tests/                   # Integration tests: spawn the real tonic server on
    ├── grpc_test.rs         # an ephemeral port, call it with a generated client
    │                        # — mirrors apps/backend test/integration.
    └── shutdown_test.rs     # The SIGTERM test: health flips, in-flight calls
                             # finish, the binary exits 0 within its budget.
```

### One-way rule — crate boundary by the compiler, direction by review

```
grpc/  →  domain/  →  infra/ (via traits)
```

The compiler enforces the **crate boundary**:

- `domain/`, `error` and `infra/` are `pub(crate)` and `grpc` is `pub`
  (declared in `lib.rs`), so domain and infra types can never appear in the
  crate's public API; a `pub` signature exposing one fails to compile (E0446).
- `main.rs` is a separate bin crate consuming the lib: it can only reach the
  `pub` surface (`config`, `grpc`, `observability`, `server`, `pb`), so it cannot call domain logic
  directly. The same applies to `tests/`, which forces integration tests
  through the real transport.

The **direction inside the crate** is a code-review rule: `pub(crate)` does not
stop `domain/` importing `grpc/`, or `grpc/` calling `infra/` directly. Reviewers
reject both, because each layer must be replaceable without touching the
others. `domain/` imports no tonic/prost types — proto structs are decoded into
plain domain structs at the `grpc/` boundary, so the transport can be swapped
without touching business logic.

### Naming convention

- Folder: `services/<runtime>/<service>` (`services/rust/keys`) — the
  runtime first, then the service's responsibility name.
- Proto package, service name and deployment names stay **language-neutral**:
  package `tropis.keys.internal.v1`, crate/binary `keys`, compose service `keys`
  — so reimplementing a service on another runtime moves its folder but
  changes no contracts or deployment names.
- Rust files: snake_case, one feature per file inside each layer
  (`domain/signature.rs`, `grpc/keys.rs`).

### Hard rules (Rust mirror of the backend hard rules)

1. `main.rs` is bootstrap only — config, tracing, server wiring, shutdown.
2. `grpc/` handlers are thin — decode, delegate, encode. Reason strings and
   error codes come from `domain/`/`error.rs`, never inline.
3. `domain/` is pure and unit-tested; anything doing IO belongs in `infra/`
   behind a trait.
4. Error → status mapping happens only in `error.rs`, and every error is an
   entry of the shared error catalog: its gRPC code and public message, plus a
   `google.rpc.ErrorInfo` detail naming the code, as the backend's RPC errors
   carry ([api-conventions.md](api-conventions.md#errors)).
5. Dependency versions live in `[workspace.dependencies]` of the root
   `Cargo.toml`; a service references them with `{ workspace = true }`, so
   every service runs identical versions.
6. Behavior shared across languages (the HMAC test vector, also pinned in the
   backend signature guard and SDK signing tests) carries a sync comment
   naming every copy.
7. The only shared library crate is `contracts-events`, generated from the proto:
   other code stays in the one service that uses
   it and becomes a shared workspace member only when a second Rust service
   needs it (the [three-tier placement rule](#three-tier-placement-rule-enums--types--utils--constants)).
8. Verify from the workspace root (the repo root) with `cargo fmt --check`,
   `cargo clippy --workspace --all-targets -- -D warnings`, and
   `cargo test --workspace` (unit + integration). CI runs the same three.

## Backend module anatomy

Every foundation module under `apps/backend/src/foundation/<name>/` and every
product feature under `apps/backend/src/features/<name>/` follows this
layout:

```
<name>/
├── <name>.module.ts         # Services and storage, no transport — imported by the modules below;
│                            #   imports every capability module it injects (CacheModule.forRoot(), …)
├── <name>-api.module.ts     # REST + public RPC controllers (public role)
├── <name>-admin.module.ts     # admin-tier RPC controllers (admin role)
├── <name>-internal.module.ts # internal-tier RPC controllers (internal role)
├── <name>-worker.module.ts  # processors, job handlers, workflow worker registration (worker role)
├── controllers/             # REST + RPC handlers (*.rpc.controller.ts, @RpcService). THIN.
│                            # No business logic — parse input, call a service, return a DTO.
├── gateways/                # WebSocket gateways. Thin like controllers.
├── services/                # ALL business logic lives here.
├── repositories/            # The ONLY place that touches the ODM (Mongoose models).
├── schemas/                 # Mongoose schemas. NEVER returned directly from an API.
├── processors/              # @EventHandler event consumers and @JobHandler
│                            # job handlers. Thin like controllers — delegate to services.
├── workflows/               # *.workflow.ts (workflow definitions, engine SDK), activity
│                            # providers and the worker registration (worker role only)
├── dto/                     # REST input validation (class-validator) + response shapes; an RPC's rules are in its proto.
├── transformers/            # entity → dto/proto mapping. Strips internal fields
│                            # (_id, __v, deletedAt…). The only door out.
├── interfaces/              # Module-internal TypeScript types.
├── constants/               # Queue definitions, topics, event names, key definitions,
│                            # error-code aliases, the authorization resource. NO magic strings.
├── utils/                   # Module-only pure functions. Zero DI, zero IO. Must be unit-tested.
├── migrations/              # <store>/NNNN-<name>: the indexes and tables the unit owns, run by the `migrate` job.
└── __tests__/               # Unit tests for the module.
```

A module creates only the folders and module files it uses; the split into
module files is what lets each role import only its own transport and
connect only to the capabilities that transport needs
([Roles](#srcroles--entry-points-and-role-roots)).

Foundation modules:

| Module           | Shape                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `user`           | Every layer except `utils/` and `gateways/`, plus CQRS folders `commands/`, `queries/`, `events/`; the closest live example. Identity and the user store; other units read users through `UserService` (`findRecipient`, `findManyByIds`, `findMember`), never its repository. Module files: `user.module.ts` (users, CQRS, storage; exports `UserService`, and `UserRepository` for this unit's own api and worker modules), `user-api.module.ts` (sign-up and one's own account), `user-admin.module.ts` (`UserAdminService`), `user-internal.module.ts`, `user-worker.module.ts` (the user events consumer: directory, cache, welcome email, starting onboarding), `user-jobs.module.ts` (retention and rebuild jobs), `user-projection.module.ts` (what the two share), `user-rebuild.module.ts` (queueing a rebuild), `user-read-models.module.ts` (where a feature registers a read model to rebuild), `user-retention-schedule.module.ts` (the daily cron) |
| `user-directory` | `services/` (`UserSearchService`, `UserSimilarityService`), `constants/` (`USER_SEARCH_INDEX`, `USER_VECTOR_COLLECTION`); `user-directory.module.ts`. Search and similarity over read models of the user store, indexed from the profile fields the user projection passes (`DirectoryEntry`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `onboarding`     | `services/` (`OnboardingService`: start, summary), `workflows/` (the Temporal workflow, its activities and worker definition), `constants/`; `onboarding.module.ts` (start, in the worker, and read, in the admin role through `UserAdminService/ListOnboarding`), `onboarding-worker.module.ts` (worker: runs the workflow; the follow-up email through `NOTIFIER`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `identity`       | `services/` (`CredentialsService`, the only code that sees a password or its hash), `repositories/`, `schemas/` (the `credentials` collection), `interfaces/`, `constants/`; one `identity.module.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `api-keys`       | `services/`, `repositories/`, `schemas/`, `interfaces/`, `constants/`; `api-keys.module.ts` (looking a partner's key up, for signed requests), `api-keys-admin.module.ts` + `controllers/` (issuing, rotating and revoking keys, admin role)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `auth`           | `controllers/`, `services/` (including the one `TokenVerifier` for REST, RPC and realtime), `dto/`, `interfaces/`, `constants/`, `decorators/` (`@OAuthProvider`), `cookies/` (the refresh cookie), `guards/` (the JWT auth guard, the OAuth-configured, CSRF, native-client and logout-actor guards) and `strategies/` (OAuth providers)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `tenant`         | `tenant-directory.module.ts` (imported by auth and user), `services/` (`TenantDirectoryService`, the `TENANT_DIRECTORY` port from `kernel/tenant/`, cached 60 s), `repositories/`, `schemas/` (the `tenants` collection), `constants/`; `tenant-admin.module.ts` + `controllers/` (`TenantAdminService`, admin role); `tenant-worker.module.ts` + `processors/` (ends the open connections of a suspended tenant)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `ops`            | `ops-admin.module.ts` + `controllers/`, `constants/` (`OpsAdminService`, admin role): dead outbox rows, jobs and messages through the `OutboxService`, `JOBS` and `MESSAGING` ports, the audit log through `common/audit`, and the stack report from the health probes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `notification`   | `interfaces/` (`NOTIFIER`, the one thing other modules use: `queueEmail()` and `sendEmailNow()` by template name), `processors/` (the `notification` job handler), `services/` (the email templates, rendered at send time from `UserService.findRecipient()`; delivery through the `MAIL` and `REALTIME` ports), `repositories/` and `schemas/` (the ledger of what was sent), `constants/` (the queue definition, `EMAIL_TEMPLATE`); one `notification.module.ts`, imported by worker modules                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `health`         | `health.module.ts` (probes + `ops-server.ts` on `OPS_PORT`, every role), `health-api.module.ts` + `controllers/health.controller.ts` (`GET /api/health`, public role), `health-rpc.module.ts` + `controllers/health.rpc.controller.ts`, `constants/health.probes.ts` (probe keys and per-role readiness sets), `services/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

Product features are listed in [Feature documentation](#feature-documentation).

### Hard rules

1. **One-way dependency flow, no layer-skipping:**

   ```
   controllers/ , gateways/ , processors/  →  services/  →  repositories/  →  schemas/
   ```

   A transport never imports a repository. A service never imports a Mongoose
   model or connection directly, and opens a transaction with
   `DocumentsPort.withTransaction` (`DOCUMENTS`), passing its `tx` to every
   repository write and to `OutboxService.write`. If you need data, ask the
   layer below you — so storage can change without touching the transports.

2. **Schemas never cross the API boundary.** Every response goes through a
   transformer, because a schema carries internal fields (`_id`, `__v`,
   `deletedAt`) that must never leak.

3. **No magic strings.** Queue definitions, event names, topics and keys →
   `constants/`, so a rename happens in one place and a typo is a compile error.
   Cache, kv, lock, ratelimit and dedup keys are declared there with
   `defineKey()` from `src/kernel/keyspace/` (tenant scope and TTL are part of
   the definition); error codes are entries of the shared catalog
   (`packages/contracts-errors/src/catalog.json`,
   [api-conventions.md](api-conventions.md#errors)), aliased in `constants/`.

4. **utils/ are pure.** If it needs injection or does IO, it's a service.

5. **Cross-module access goes through the other module's services or events**,
   never its `repositories/` or `schemas/`.

6. **A module owns what it registers.** Its queues (`JobsModule.forFeature`),
   workflows (`WorkflowModule.forFeature` for the types it starts,
   `WorkflowWorkerModule.forFeature` in its worker module for the definitions
   and activities), metrics (`makeCounterProvider` and friends as providers of
   its own module) and authorization resource (`@Authorize('<resource>', …)`)
   are declared by the module itself, so the foundation holds no list of them
   and removing the module removes them.

7. **Authorization is declared, not coded.** A handler that requires a
   permission carries `@Authorize(resource, action)`; the HTTP
   `AuthorizeGuard` and the RPC authorization interceptor enforce it before
   the handler runs. Where a record's owner decides, the handler
   names the owner (`@Authorize('account', 'read', { field: 'id' })`) and the
   policy rules on it. A handler only calls `RpcAuthzService.assert()` when part
   of a request needs a permission of its own (writing `status`).

8. **A unit reads and writes only its own data.** Every Mongo collection,
   keyspace module (`defineKey({ module })`), ClickHouse or Postgres table,
   vector collection, search index and graph label is listed under its unit
   in `src/config/data-owners.ts`; another unit that needs the data asks the
   owner (its service, an RPC or an event). CI fails a name used outside
   its owner's folder, or listed and no longer used
   (`src/config/__tests__/data-owners.spec.ts`); boot fails a Mongo model on
   a collection no unit owns, or a second model on an owned one
   (`infrastructure/documents/adapters/mongoose/collection-owners.ts`); and
   ESLint keeps the raw connection (`InjectConnection`, `mongoose`'s default
   export) inside `infrastructure/documents/adapters/`.

9. **Consumers are `@EventHandler` methods.** The decorator names the topic and
   the subscription; the method gets decoded data with the envelope's tenant
   bound (data naming another tenant is dropped) and wraps its work in
   `Idempotency.once()` / `onceEach()` (the dedup claim, a short TTL so an abandoned attempt does not block the retry for long, extend on
   success, release on failure), so no processor re-implements the delivery
   rules.

### Enforcement (dependency-cruiser)

Config: `apps/backend/.dependency-cruiser.cjs`; run with
`pnpm --filter @tropis/backend lint:arch` (CI runs it in the backend job). All
rules are `error` severity. It cruises `src/` and `test/`; unit tests under
`src/` are excluded, and the suites under `test/` are checked only by the two
test rules.

| Rule                                          | Blocks                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `no-circular`                                 | Runtime dependency cycles (type-only cycles are allowed)                                                                                                                                                                                                                                                                                                                                |
| `kernel-depends-on-nothing`                   | `src/kernel/` importing anything else in `src/`                                                                                                                                                                                                                                                                                                                                         |
| `infrastructure-outbound-only`                | `src/infrastructure/` importing `src/transport/`, `src/common/`, business code or a role                                                                                                                                                                                                                                                                                                |
| `foundation-not-into-business`                | `src/kernel/`, `src/infrastructure/`, `src/common/`, `src/transport/` or `src/config/` importing `src/foundation/` or `src/features/`                                                                                                                                                                                                                                                   |
| `foundation-tests-not-into-features`          | A suite under `apps/backend/test/` importing `src/features/`, unless it lives under `test/integration/features/<name>/`, so deleting a feature leaves the foundation suites intact                                                                                                                                                                                                      |
| `feature-tests-only-into-own-feature`         | A suite under `test/integration/features/<name>/` importing another feature                                                                                                                                                                                                                                                                                                             |
| `modules-not-into-features`                   | A foundation module (`src/foundation/`) importing a product feature (`src/features/`)                                                                                                                                                                                                                                                                                                   |
| `no-cross-feature-imports`                    | One feature importing another                                                                                                                                                                                                                                                                                                                                                           |
| `units-use-public-surface`                    | A module or feature importing anything of another unit except its `*.module.ts` files and its `services/`, `constants/`, `interfaces/` and `dto/`                                                                                                                                                                                                                                       |
| `no-upward-layer-imports`                     | Inside a unit, `services/`, `commands/`, `queries/`, `repositories/` or `schemas/` importing the unit's transports                                                                                                                                                                                                                                                                      |
| `storage-not-into-services`                   | A unit's `repositories/` or `schemas/` importing its `services/`, `commands/` or `queries/`                                                                                                                                                                                                                                                                                             |
| `services-not-into-schemas`                   | A unit's `services/`, `commands/` or `queries/` importing its `schemas/` other than type-only (they reach storage through repositories)                                                                                                                                                                                                                                                 |
| `transports-not-into-repositories-or-schemas` | `controllers/`, `gateways/` or `processors/` → `repositories/` / `schemas/`                                                                                                                                                                                                                                                                                                             |
| `no-cross-unit-repositories-or-schemas`       | Module or feature A → B's `repositories/` or `schemas/`                                                                                                                                                                                                                                                                                                                                 |
| `only-adapters-import-drivers`                | Runtime imports of a driver package (the `DRIVER_PACKAGES` list: `ioredis`, `pulsar-client`, `kafkajs`, `pg`, `bullmq`, `nodemailer`, `neo4j-driver`, `socket.io`, `@temporalio/*`, …) outside `src/infrastructure/*/adapters/` and `src/infrastructure/connections/`. Type-only imports are allowed                                                                                    |
| `mongoose-only-in-persistence`                | Runtime `mongoose` / `@nestjs/mongoose` imports outside adapters, connections, each unit's `repositories/`, `schemas/` and `*.module.ts` files (schema registration), and the outbox schema, service, leases and modules                                                                                                                                                                |
| `workflow-sdk-only-in-workflows`              | `@temporalio/workflow` imported outside adapters and `*.workflow.ts` files                                                                                                                                                                                                                                                                                                              |
| `ports-have-no-driver-types`                  | Any `*.port.ts` (in `infrastructure/` or `common/`) importing a driver package, even type-only                                                                                                                                                                                                                                                                                          |
| `business-not-into-capability-adapters`       | `src/foundation/`, `src/features/`, `src/common/`, `src/kernel/` or `src/transport/` importing an adapter; business code injects the port token, and the capability module picks the adapter from config                                                                                                                                                                                |
| `business-not-into-connections`               | `src/foundation/`, `src/features/`, `src/common/`, `src/kernel/` or `src/transport/` importing `src/infrastructure/connections/`                                                                                                                                                                                                                                                        |
| `connections-only-from-adapters`              | Infrastructure files other than adapters, connections and capability `*.module.ts` files importing `connections/`                                                                                                                                                                                                                                                                       |
| `roles-are-composition-roots`                 | Anything outside `src/roles/` importing a role root                                                                                                                                                                                                                                                                                                                                     |
| `roles-import-no-other-role`                  | One role root importing another; only the `all` root (`roles/all/all.module.ts`) combines them                                                                                                                                                                                                                                                                                          |
| `role-<name>-limits`                          | One rule per role, derived from `apps/backend/roles.json`: a role without `background` reaching processors, jobs, workflows or the relay; without `crons` any `*.schedule.ts`; without a public inbound API any controller or gateway (an admin- or internal-RPC-only role keeps its own tier's handlers); any role another tier's handlers, and the operator UI, which only `all` runs |
| `token-issuer-only-where-people-sign-in`      | A role other than public reaching the module that issues access tokens                                                                                                                                                                                                                                                                                                                  |
| `passwords-only-in-identity`                  | A module or feature other than `foundation/identity/` importing the password hasher; it asks `CredentialsService` instead                                                                                                                                                                                                                                                               |
| `crons-only-in-schedules`                     | `@nestjs/schedule` imported outside `*.schedule.ts` and the scheduler root (`roles/scheduler/scheduler.module.ts`, which registers `ScheduleModule`)                                                                                                                                                                                                                                    |

Carve-outs, and why:

- `mongoose` and `@nestjs/mongoose` are the drivers allowed outside adapters:
  repositories are the documents adapter layer of their module, because a
  query-shaped documents port would only re-implement the ODM; a module file
  registers its schemas with `MongooseModule.forFeature`.
- `*.workflow.ts` may import `@temporalio/workflow`: a workflow definition
  runs inside the engine and is written against its SDK. It lives in the
  owning module's `workflows/`, which only the worker role reaches.

### Three-tier placement rule (enums / types / utils / constants)

> **Start at the smallest scope; promote when a second consumer appears.**

| Tier | Where                                                              | When                                                             |
| ---- | ------------------------------------------------------------------ | ---------------------------------------------------------------- |
| 1    | `<modules or features>/<name>/constants/`, `interfaces/`, `utils/` | Used by a single module                                          |
| 2    | `apps/backend/src/common/`                                         | Used by 2+ backend modules                                       |
| 3    | `packages/shared/src/`                                             | Shared with frontend / SDK, or an event contract two units share |

Never put something in `packages/shared` "just in case" — promote on the second
real consumer. Code that is shared early is shaped by guesses, and every extra
consumer makes it harder to change.

## Adding a backend module — step by step

<!-- doc-paths: example (the `order` paths below are what a new module would create) -->

Example feature: `order` (a product feature, so under `src/features/`; a
foundation module goes under `src/foundation/` and follows the same steps).
Read `foundation/user/` alongside these steps; it is the closest live example.

1. **Proto.** Create `proto/order/v1/order.proto` (package `tropis.order.v1`,
   service `OrderService`). Add-only rules apply from day one —
   [api-conventions.md](api-conventions.md). Run `buf lint` / `buf breaking`.

   ```proto
   syntax = "proto3";
   package tropis.order.v1;

   service OrderService {
     rpc Create (CreateOrderRequest) returns (OrderResponse);
     rpc FindById (FindOrderRequest) returns (OrderResponse);
   }
   ```

2. **Generate types.** Run `make proto` to regenerate the protobuf-es types in
   `packages/sdk/src/gen/` and `apps/backend/src/gen/`. No listener
   registration is needed: `RpcServer` discovers every `@RpcService` provider,
   and the proto path decides the tier (`proto/<domain>/internal/v1/` is
   served only on the internal listener).
3. **Skeleton.** `features/order/order.module.ts` plus the folders from the
   [anatomy](#backend-module-anatomy) it needs, and its entry in
   [Feature documentation](#feature-documentation).
4. **Schema** — `schemas/order.schema.ts`: Mongoose schema (money →
   PostgreSQL through a capability). Never returned from an API. List its
   collection, and every key module, table or index the unit adds, under
   `features/order` in `src/config/data-owners.ts`.
5. **Repository** — `repositories/order.repository.ts`: the only file that
   touches the ODM. Expose intent-named methods (`findById`, `create(tenantId,
data, tx?)`), not query builders.
6. **Service** — `services/order.service.ts`: all business logic. Injects the
   repository, `OutboxService` and capability ports (`JOBS`, `CACHE`, …) —
   never drivers. On state change, write the domain row **and the outbox
   entry in one transaction**: `DOCUMENTS.withTransaction(async (tx) => {
repo.create(…, tx); outbox.write({…}, tx); })` (see
   `foundation/user/commands/create-user.command.ts`).
7. **Capabilities** — `order.module.ts` imports every capability module its
   providers inject (`DocumentsModule.forRoot()`, `OutboxModule.forRoot()`,
   `CacheModule.forRoot()`, …). Each `forRoot()` returns one shared module, so
   importing it again elsewhere opens nothing twice, and a role connects only
   to what its modules import.
8. **Controllers** — `order.rpc.controller.ts`, decorated with
   `@RpcService(OrderService)` and registered as a provider of the `-api`
   module, implements `tropis.order.v1.OrderService`: `@Authorize('order',
'create')` on each method that needs a permission, then validate → service →
   transformer. Add the `order` resource to
   `apps/backend/policy/authz.rego` and run `make policy`. Operations on other
   people's records go in `proto/order/admin/v1/`, served by an
   `order-admin.module.ts`. A REST
   controller only for a REST-only case (upload, OAuth callback, webhook — see
   [api-conventions.md](api-conventions.md)).
9. **Transformer** — `transformers/order.transformer.ts`: entity → proto/DTO,
   strips internal fields (compare `foundation/user/transformers/user.transformer.ts`).
10. **Constants** — `constants/order.constants.ts`: topics (logical names, e.g.
    `order-events`), event names, key definitions (`defineKey()`), queue
    definitions, the authorization resource and aliases of the order's catalog
    error codes (new codes go into `packages/contracts-errors/src/catalog.json`).
11. **Domain events** — the event is a message in `proto/events/v1` (see
    `user.proto`) whose `(tropis.events.v1.event)` option names its type
    (`sales.order.placed`) and topic; add its schema to `SCHEMAS` in
    `packages/contracts-events/src/registry.ts`, the type to `EVENT_TYPES`
    (`event-types.ts`; the registry refuses a type missing there), and a
    golden vector to `proto/events/v1/testdata/<type>.json`. Then `make
proto` and `pnpm -w build:packages`. The outbox refuses data that does
    not match the message, and consumers dead-letter it
    ([api-conventions.md](api-conventions.md#event-payloads)).
12. **Outbox publish** — `OutboxService.write({ topic, aggregateId, type,
tenantId, data }, tx)` stores the event with its CloudEvents attributes;
    the relay (`src/infrastructure/outbox/outbox.relay.ts`) publishes `data` as
    the body through the `MESSAGING` port, in order per aggregate. Domain
    events always go through the outbox; lossy-tolerant telemetry
    (`features/tracking/`) publishes directly — see
    [tech-decisions.md → Tracking](tech-decisions.md#tracking-user-behavior-instrumentation).
13. **Processors** — a broker consumer is an `@EventHandler` method
    (`MessagingModule.forRoot()` for `Idempotency`; pattern: `foundation/user/processors/user.processor.ts`)
    and delegates to a service; a job handler is `@JobHandler(queue)` with the
    queue declared by `JobsModule.forFeature([ORDER_QUEUE])` in the module
    that owns it (pattern: `foundation/notification/`). Both are provided only by
    a module of the worker role, which `roles/worker/worker.module.ts` lists
    under the profile that runs it (consumers: `events`, job handlers: `jobs`);
    a unit with both has a module for each (pattern: `foundation/user/`).
14. **Tests** — unit: `__tests__/order.service.spec.ts` with a mocked repository
    (pattern: `foundation/user/__tests__/user.service.spec.ts`); integration:
    `apps/backend/test/integration/order.integration.spec.ts` with Testcontainers
    (a product feature's suite goes in `test/integration/features/<feature>/`)
    (`make test-int`). Details: [testing.md](testing.md).
15. **Wire it up** — import each module file in the role root that runs it
    (`src/roles/public/public.module.ts`, `src/roles/worker/worker.module.ts`,
    …); `lint:arch` rejects a controller reachable from the worker, a
    processor reachable from public, and any import of another feature. New
    env vars go into the Joi schema and `.env.example`; read them with
    `config.getOrThrow()` when the schema has a default, never with a second
    default at the call site.

### Adding an RPC to a module that exists

1. The method, its messages and the rule of each request field, in the proto.
   Then `make proto`.
2. The handler in the controller, with `@Authorize(resource, action)` or
   `@Public()`; `@Audited` when it changes something.
3. A new resource or action: `apps/backend/policy/authz.rego`, then
   `make policy`.
4. A test of the behaviour, and the method's row in
   [api-conventions.md](api-conventions.md).

The SDK needs nothing: its clients are generated, and only a method the app
calls under a friendlier name gets a line in `packages/sdk/src/api.ts`. What is
forgotten stops the work, not the user: `tsc` a missing handler, the boot a
missing access rule or a field without a rule, CI generated code that was not committed.

Checklist:

- [ ] proto in `proto/order/v1/`, buf passes, `make proto` run
- [ ] one-way layering respected (`pnpm --filter @tropis/backend lint:arch`)
- [ ] capability modules imported where injected
- [ ] `@Authorize` on every protected handler, resource in `authz.rego`, `make policy` run and the module committed
- [ ] transformer on every outbound shape
- [ ] constants file, no magic strings
- [ ] event type in `packages/contracts-events`, published via outbox
- [ ] unit + integration tests
- [ ] modules split by transport and imported in the role roots that run them
- [ ] entry in [Feature documentation](#feature-documentation) with the removal steps
- [ ] `.env.example` + Joi schema updated if new config

<!-- /doc-paths -->

## `src/common/` and `src/kernel/`

`common/` (tier 2) holds cross-module concerns that need a capability port:
today `audit/` (`AuditModule`, `AuditLogService`, `AuditReader`, `@Audited()`, the HTTP
`AuditInterceptor`; the RPC server audits in `transport/rpc/interceptors/`).
It never imports a module or a feature. `kernel/` holds what needs no
capability at all:

```
kernel/
├── auth/              # TokenVerifier port + request credential extraction (REST, RPC, WS); ports for
│                      #   the member directory, API keys and credential attempts
├── errors/            # AppError, normalisation to catalog codes, RFC 9457 problem details,
│                      #   validation field violations
├── keyspace/          # defineKey() builders, branded key and TenantId types
├── observability/     # logger port, metrics registry + RED metrics, W3C trace
│                      #   propagation, request context, PII redaction, service info
├── pagination/        # page tokens of list calls
├── tenant/            # tenant resolution + context, the TenantDirectory port
│                      #   (implemented in foundation/tenant/)
└── utils/             # pure helpers (escape-html, object-id)
```

Guards, filters, interceptors, middleware and `@Authorize` belong to the
protocol they serve, in `transport/`.

How these behave at runtime (tenancy, tracing, logging, errors):
[architecture.md](architecture.md) and
[api-conventions.md](api-conventions.md#errors).

`pipes/`, `enums/`, `types/` do not exist; create one only for a tier-2
consumer, because empty folders invite speculative code.

## `src/roles/` — entry points and role roots

One codebase, six deployable roles and the `migrate` job, each its own entry point and, but for `migrate`, root module
([architecture.md](architecture.md#backend-roles)):

```
src/roles/
├── all/                     role.ts, main.ts, all.module.ts        every role in one process (`make dev`, e2e); not in roles.json, so never an image
├── shared/
│   ├── core.module.ts       validated config, observability, tenant context, event emitter, metrics registry, ops listener
│   ├── validated-config.ts  Vault KV into process.env, then the validated ConfigModule
│   ├── bootstrap.ts         bootstrapRole(): process guards, surfaces, ops port; shutdownRole() on SIGTERM/SIGINT
│   ├── http-edge.module.ts  what every HTTP request passes: guards, interceptors, middleware
│   ├── http.surface.ts      Express app + HTTP config (public, realtime, all)
│   ├── realtime.surface.ts  ends the open streams and sockets on shutdown (realtime, all)
│   └── rpc.surface.ts       RPC listeners per tier
├── public/                  role.ts, main.ts, public.module.ts     HTTP, public RPC
├── admin/      role.ts, main.ts, admin.module.ts      admin RPC
├── internal/   role.ts, main.ts, internal.module.ts   internal RPC
├── realtime/                role.ts, main.ts, realtime.module.ts   event stream, presence
├── worker/                  role.ts, main.ts, worker.module.ts     consumers, relay, job workers, workflow workers; one part of them by WORKER_PROFILE
├── scheduler/               role.ts, main.ts, scheduler.module.ts  cron triggers that enqueue jobs
└── migrate/                 role.ts, main.ts                       no Nest app: runs the migrations and ends
```

- `role.ts` is the entry's first import: it sets `SERVICE_ROLE` before tracing
  starts, so every span and log record carries the role.
- `CoreModule` holds nothing that touches a datastore. A root imports module
  files by transport (`-api`, `-admin`, `-internal`, `-worker`), foundation modules
  first and product features after them, and the capability-side role
  modules (`infrastructure/jobs/jobs-workers.module.ts`,
  `jobs-dashboard.module.ts`, `outbox/outbox-relay.module.ts`,
  `outbox-sweep.module.ts`, `outbox-schedule.module.ts`, `WorkflowWorkerModule.forRoot()`); the
  capabilities come in with the modules that use them. So the scheduler
  connects only to the jobs store, the internal role only to what the
  internal user RPC needs, and a capability no imported module uses is never
  connected.
- `esbuild.config.mjs` bundles each role entry from the tsc output into
  `dist/<role>/main.js`, and every `*.workflow.js` beside the worker bundle,
  so a role's bundle and image contain only the code its root reaches;
  `pnpm start:<role>` runs it.
- A cron is a `*.schedule.ts` provider whose method only enqueues a job; the
  work is a `@JobHandler` in a `*.job.ts` or processor that the worker runs.

## `src/infrastructure/` — capability ports and adapters

Each capability is named by its responsibility; the technology is an adapter
behind it, so swapping or mocking a datastore is a configuration change.

```
infrastructure/
├── <capability>/
│   ├── <capability>.port.ts   interface + DI token (a Symbol, e.g. CACHE); domain types only
│   ├── <capability>.client.ts where several drivers share rules: the port over a <Capability>Driver (tenancy, codec)
│   ├── <capability>.module.ts forRoot(): one shared module per process, a defineCapability() of its adapters
│   ├── <capability>.health.ts reports up / down / disabled
│   ├── adapters/<tech>/       the implementation over one driver
│   ├── adapters/disabled/     every call throws CapabilityDisabledError (the cache's is a pass-through)
│   └── __tests__/             unit tests; <capability>.conformance.ts (where present) is the suite every adapter passes
├── capability/                defineCapability (adapter selection, connection imports, metrics), disabled error, health, TTL helpers
├── connections/<tech>/        driver clients shared by several adapters (redis, pulsar, aerospike)
├── migrations/                the runner of the `migrate` role; each unit keeps its own in `migrations/`
└── outbox/                    OutboxService, relay (worker), sweep schedule (scheduler)
```

Business code injects a port by its token and never imports an adapter, a
connection or a driver at runtime (the rules in
[Enforcement](#enforcement-dependency-cruiser)).

**Modelling.** Every capability module has the same shape, so a reader knows
one and knows all:

- `forRoot()` returns the same module object on every call, so each Nest
  module that injects a capability imports `XModule.forRoot()` itself, and a
  process still gets one instance. Capability modules are not global: a
  missing import fails at boot instead of working only while some other
  module happens to import it.
- The module is a `defineCapability({ selector, fallback, adapters, … })`
  (`capability/define-capability.ts`): one entry per adapter, which says what
  it is created from. Reading the selector, metrics and the exports are the
  helper's, so no module repeats them.
- **Where a connection lives.** A driver client that several adapters share is
  a module in `connections/<tech>/`, named by the adapter's `connection`; one
  that a single adapter uses is opened by that adapter's `create`, and closed
  by it at shutdown. Either way it exists only when the adapter is selected: Redis only
  when a redis adapter is selected, Pulsar only with `MESSAGING_ADAPTER=pulsar`,
  Aerospike only with `KV_ADAPTER=aerospike`, the Postgres pool only when the
  vector capability is imported with `VECTOR_ADAPTER=pgvector`. The selection
  is read after the Vault KV secrets are merged (`secrets/secrets-env.ts`),
  never at import time, so Vault can supply it.
- A capability that serves several modules has an open registry instead of a
  list: `JobsModule.forFeature(queues)` (`jobs.registry.ts`; the capability
  owns only the dead-letter queue and its `DeadLetterJob`),
  `WorkflowModule.forFeature({ queue, workflowTypes })` and
  `WorkflowWorkerModule.forFeature({ queue, workflowsPath, activities })`
  (`workflow.registry.ts`; one engine worker per queue). A queue or workflow
  exists in a role only when a module of that role declares it.
- Health probes are named by capability; a connection has no probe of its
  own, because the capability probe already reaches it through its adapter.

**File naming.** A technology name appears exactly where the code depends on
that technology, and nowhere else:

| Where                                   | Name                            | Example                                                                                |
| --------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------- |
| Capability folder, port, module, client | capability only                 | `cache/`, `cache.port.ts`, `cache.client.ts`                                           |
| Inside `adapters/<tech>/`               | `<tech>-<capability>.<kind>.ts` | `redis-cache.driver.ts`, `pulsar-messaging.adapter.ts`, `temporal-workflow.adapter.ts` |
| Inside `connections/<tech>/`            | `<tech>-<role>.<kind>.ts`       | `redis-connection.module.ts`, `pulsar.probe.ts`                                        |

Why: business code imports only the capability names, so it reads as what it
needs ("cache") and survives a technology swap untouched; adapter files carry
the technology so an editor tab, a stack trace or a search result says which
technology the code belongs to. Since modules may not import `adapters/` or
`connections/`, a technology-named import in business code is itself the
violation, visible at a glance. The same holds for names in business code:
topics are logical (`user-events`; the Pulsar adapter maps them to
`persistent://<PULSAR_NAMESPACE>/<topic>`), subscriptions and constants carry no
technology.

The kind suffix says what the file implements:

- `.adapter.ts` implements the port directly (`pulsar-messaging.adapter.ts`).
- `.driver.ts` implements the narrower technology interface
  (`<Capability>Driver` in the port file) behind a shared
  `<capability>.client.ts` (cache, graph, olap, search, vector). The client holds the rules every technology must follow, such as
  the tenant fence, key building and mapping guarantees, so they are written
  once and no driver can skip them.
- `.module.ts`, `.service.ts`, `.processor.ts`, `.health.ts` keep their Nest
  meaning.

| Capability    | Token                                                                                            | Adapters                                                                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `documents`   | `DOCUMENTS`                                                                                      | `mongoose` (plus `tenant-scope.ts`, the tenant fence for repositories, and `withTransaction`)                                                  |
| `relational`  | `RELATIONAL`                                                                                     | `postgres` (node-postgres pool, row-level security, verified TLS)                                                                              |
| `vector`      | `VECTOR`                                                                                         | `pgvector`, `disabled`                                                                                                                         |
| `graph`       | `GRAPH`                                                                                          | `neo4j`, `disabled`                                                                                                                            |
| `search`      | `SEARCH`                                                                                         | `elasticsearch`, `disabled`                                                                                                                    |
| `olap`        | `OLAP`                                                                                           | `clickhouse`, `disabled`                                                                                                                       |
| `warehouse`   | `WAREHOUSE`                                                                                      | `trino`, `disabled`                                                                                                                            |
| `objects`     | `OBJECTS`                                                                                        | `s3`, `disabled`                                                                                                                               |
| `cache`       | `CACHE`                                                                                          | `redis`, `disabled`                                                                                                                            |
| `kv`          | `KV`                                                                                             | `redis`, `aerospike`, `disabled`                                                                                                               |
| `lock`        | `LOCK`                                                                                           | `redis`, `disabled`                                                                                                                            |
| `ratelimit`   | `RATE_LIMIT`                                                                                     | `redis`, `disabled`                                                                                                                            |
| `dedup`       | `DEDUP`                                                                                          | `redis`, `disabled`                                                                                                                            |
| `messaging`   | `MESSAGING`                                                                                      | `pulsar`, `kafka`, `disabled` (plus `@EventHandler`, `Idempotency`)                                                                            |
| `jobs`        | `JOBS`                                                                                           | `bullmq` (queue registry, `@JobHandler`, Bull Board, `DeadLetterJob`)                                                                          |
| `workflow`    | `WORKFLOW`                                                                                       | `temporal` (client, one worker per registered queue), `disabled`                                                                               |
| `realtime`    | `REALTIME`                                                                                       | `redis` (7+: a stream and a sharded channel per tenant; presence in hashes and pub/sub), `local`                                               |
| `secrets`     | `SECRETS`                                                                                        | `vault`, `env`                                                                                                                                 |
| `policy`      | `POLICY`                                                                                         | `opa-wasm` (the compiled policy, in process)                                                                                                   |
| `mail`        | `MAIL`                                                                                           | `smtp`, `log`                                                                                                                                  |
| `human-check` | `HUMAN_CHECK`                                                                                    | `disabled`, `turnstile`                                                                                                                        |
| `flags`       | `FLAGS`                                                                                          | `defaults` (as the code has them), `flagd` (OpenFeature, from the file `FLAGS_FILE`)                                                           |
| `crypto`      | `PASSWORD_HASHER`, `TOKEN_SIGNER`, `TOKEN_KEYS`, `KEYED_HMAC`, `REQUEST_SIGNATURES`, `DATA_KEYS` | `local`, `native` (the Rust keys service); one selector, `KEYS_ADAPTER`. Hashing and verifying tokens need no private key and are always local |

The adapter env vars and their defaults:
[development.md](development.md#environment-variables). Which technology owns
which job: [tech-decisions.md](tech-decisions.md).

Role-side modules (job workers, Bull Board, relay, outbox schedule, workflow
worker) sit next to their capability and are imported only by the role root
that runs them ([`src/roles/`](#srcroles--entry-points-and-role-roots)).

`src/transport/rpc/` holds the RPC server plumbing: `RpcModule.forRoot()` with `RpcServer`
(Connect, gRPC and gRPC-Web per listener; `rpc-listener.ts` serves HTTP/1.1 +
h2c on one port, with its transport limits), `@RpcService`, `interceptors/`
(metrics, correlation, access log, errors, client version, admission,
service identity, rate limit per address, human check, authentication, rate
limit per user and tenant, tenant, audit, authorization, validation),
`rpc-handler-index.ts` (finds the handlers), `rpc-validation.ts` (the rules in
the proto),
`rpc-access.ts` (who may call a method), `rpc-authz.service.ts`
(the verified caller for handlers), `rpc-errors.ts`, `rpc-cors.ts`,
`reflection.ts`, `standard-health.ts`.

Per-module RPC handlers live in each module's `controllers/`, not here.
`.proto` files live in `proto/` and are compiled into generated code under
`src/gen/` (`make proto`), so nothing reads a `.proto` at runtime;
internal-tier protos at `proto/<domain>/internal/v1/` are excluded from SDK
codegen ([api-conventions.md](api-conventions.md)).

Two behaviors to rely on:

- **Graceful degradation** — modules warn and continue when their backing service
  is down; the per-dependency behavior is in
  [tech-decisions.md → Degradation behavior](tech-decisions.md#degradation-behavior).
- **Queue policy** — retry and dead-letter behavior per queue:
  [architecture.md → Dead-letter handling](architecture.md#dead-letter-handling).

## `src/config/`

Joi env validation on startup (`env.validation.ts`, from the keys in
`env/*.env.ts`; each role validates only the keys it uses), the CORS allow-list
(`cors.constants.ts`), the HTTP prefix (`http.constants.ts`) and the RPC
reflection gate (`grpc-reflection.ts`), and who owns each piece of stored
data (`data-owners.ts`, hard rule 8 above). Every env var the code reads is
declared in the Joi schema and `.env.example`, so a misconfigured deploy
fails at boot, not at first use; a value with a schema default is read with
`config.getOrThrow()`, so the default has one owner.

## Shared package (`packages/shared`)

`@tropis/shared` is a compiled TypeScript library imported by the backend and
the frontend. Code lives here only when both sides must agree on a contract
(tier 3 of the placement rule).

```
packages/shared/src/
├── events/     event-types.ts (ANALYTICS_EVENT_TYPES),
│               tracking-events.ts (TRACKING_EVENTS — see tracking-plan.md)
├── errors/     stack-frames.ts (an error as frames, without its message)
├── http/       headers.ts, native-clients.ts
└── index.ts    barrel
```

Two contract packages hold what other languages read too:

```
packages/contracts-events/src/     @tropis/contracts-events (backend)
├── gen/            generated from proto/events/v1 (make proto; json_types)
├── registry.ts     type → topic → message, from the proto option;
│                   encodeEventData (publish, strict), decodeEventData (consume)
├── event-types.ts  EVENT_TYPES, LEGACY_EVENT_TYPES, canonicalEventType
├── user-events.ts  USER_EVENTS_TOPIC and the user events' data types
├── audit-events.ts the audit entry's data type
└── envelope.ts     CloudEvents envelope, event type rule
packages/contracts-errors/src/     @tropis/contracts-errors (backend, SDK)
├── catalog.json    the error catalog, the one source (Rust tests read it)
├── catalog.ts      ERROR_CATALOG and lookups over catalog.json
├── problem.ts      RFC 9457 shape
└── error-codes.ts  ERROR_CODES
```

And one the frontends share:

```
packages/design-tokens/src/        @tropis/design-tokens (helm, harbor)
├── tokens.css        the palette and shadows, light and `.dark`
└── system-dark.css   the same dark theme by system preference (harbor)
```

It holds values only; components are not shared. The contract packages pair with `proto/events/v1/testdata` (golden vectors) and
`services/rust/contracts-events` (the Rust types). CI builds the three
packages (`pnpm -w build:packages`) before the backend and helm checks,
because their imports resolve from `dist/`, and runs their tests in the
`shared` job.

## Frontend — helm (`apps/frontend/helm/src/`)

The frontend is split by audience: **helm** is the logged-in console
(React + Vite SPA, no SEO — crawlers are kept out by `public/robots.txt` (`Disallow: /`), and every page also sets `<Seo noindex />`); **harbor** is
the public site ([below](#frontend--harbor-appsfrontendharbor)). SEO/rendering
split: [web-quality.md](web-quality.md).

Feature-first — the frontend mirror of the backend's module anatomy.

```
main.tsx           # entrypoint — the only file allowed to import app/
app/               # App shell: App.tsx (providers), routes.tsx (the route table),
│                  #   Root.tsx (sign-in gate), Shell.tsx (sidebar nav + mobile top
│                  #   bar), preload.ts, RouteErrorBoundary, PageTracker,
│                  #   ThemeProvider (light default / dark / system), native-shell
│                  #   hooks (useNativeBackButton, useKeyboardAwareInputs)
features/          # one folder per domain feature: analytics, auth, errors
├── <feature>/     #   (ErrorBoundary, QueryPanel), onboarding, ops, points,
│                  #   privacy, seo, tracking, updates, users
│   ├── api/         # its server data: keys.ts, queries.ts, mutations.ts
│   ├── components/  # feature-private components
│   ├── __tests__/   # feature specs
│   └── index.ts     # barrel — the feature's public surface (with api/keys.ts)
pages/             # Route-level views — THIN: compose features, no business logic
                   #   (AnalyticsPage, EventsPage, UsersPage, PointsPage, StackPage); <name>.route.ts is
                   #   the chunk: the page and `prefetch()`, the reads it opens with
components/        # Shared *presentational* components used by 2+ features (Page and Section,
                   #   BarList, VirtualRows, ConfirmButton, Toasts)
├── ui/            # shadcn/ui primitives (badge, button, card, dialog, dropdown-menu,
│                  #   input, label, select, table) — copied-in, owned code restyled
│                  #   onto the design tokens (@tropis/design-tokens) (edit freely)
state/
├── zustand/       # Global client state (authStore, presenceStore, toastStore)
├── tanstack/      # queryClient, and who is signed in: useCan (usePermissions.ts)
└── Can.tsx        # <Can perm="user:create">: shows a control by permission
mock/              # `pnpm dev:mock`: the backend that runs in the page
lib/               # SDK wiring: api.ts, tracking.ts, realtime.ts, env.ts, error.ts,
                   #   webVitals.ts, utils.ts (shadcn `cn`), forms.ts, i18n.ts,
                   #   format.ts (Intl), useUrlState.ts, native.ts (shells)
locales/           # en/common.json (default), en/<page>.json (with its page), zh/common.json
```

Only `index.ts` is mandatory in a feature; the subfolders appear when used.

`lib/error.ts` re-exports `parseApiError` from `@tropis/sdk`, which converts any
thrown value (RFC 9457 problem, Connect error, network failure) into one
`ApiError`: catalog `code`, safe `message`, `status`, `retryable`,
`fieldErrors`, `traceId`, `isAuth`, `isNetwork`. Catch API errors through it rather than reading
`err.message`, so every screen shows the same error text.

### Pages, and loading them ahead

Every page is a chunk of its own. Pointing at its link, or going there, loads
the chunk and runs its `prefetch()` side by side (`app/preload.ts`), so by the
click the page is usually there with its data. A read declared with
`queryOptions` in the feature's `api/queries.ts` serves both the hook and the
prefetch, under one key.

What a visitor needs (the sign-in form) and what a signed-in user needs (the
shell, its menus) load apart as well. `scripts/check-bundle-size.mjs` holds
the budget of a first visit.

### Who sees a control

By permission, never by the name of a role: `useCan('user:manage_roles')` or
`<Can>`. The server lists what the caller's roles grant
(`AuthService.GetCurrentUser`, from `policy/authz.rego`), so a changed policy
changes the console without a release. It is for showing only; the server
checks every call.

### Without a backend

`pnpm --filter @tropis/helm dev:mock` runs the console against
`@tropis/sdk/mock`: a backend in the page, with people, events, pushes and
presence. Sign in as `admin@`, `editor@`, `viewer@` or `member@example.com`,
as `operator@` (runs the platform) or `owner@example.com` (an admin as well),
password `Password123!`. `?mock-latency=800` slows its answers,
`?mock-push=0` stops the pushes. `?mock-events=20000&mock-users=2000`
fills the long lists, `?mock-graph=0` switches the membership graph off,
`?mock-failures=0`, `?mock-broker=kafka` and `?mock-olap=0` change what the
Operations page has to show,
`?mock-too-old=1` refuses the console's version. It implements the generated services, so a
contract change that it does not follow fails the build; tests of whole
screens use it too (`app/__tests__/routes.test.tsx`).

### State management

| Where                | Pattern             | Use for                                      | Limitation                                        |
| -------------------- | ------------------- | -------------------------------------------- | ------------------------------------------------- |
| component `useState` | Local state         | Form state, UI toggles, component-local data | Lost on unmount; no sharing without prop-drilling |
| `state/zustand/`     | Global client store | Auth session, toasts, UI globals             | Manual invalidation; no background refetch        |
| `features/*/api/`    | TanStack Query      | Any server data                              | Overkill for purely local UI state                |

State someone would want back after a reload, with Back or from a link (a
search, a selection) goes in the URL: `useUrlState(schema)`.

A panel of server data renders through `QueryPanel` (or `QueryState` without the
card), which owns its loading, failed, empty and not-current states. Pages wrap
the feature's component in it, so the component only ever gets data.

`queryClient.ts` defaults: `staleTime` 30 s, `gcTime` 5 min, up to 2
retries of an error the catalog marks `retryable`, `refetchOnWindowFocus: true`; mutations do not retry. Never mirror server data
into Zustand — two caches of the same data disagree.

### `@tropis/sdk` client

All backend calls go through `@tropis/sdk` (`packages/sdk`), wired up once in
`src/lib/api.ts`. Connect RPC is the default transport; REST is used only for the
approved cases ([api-conventions.md](api-conventions.md)).

```
Browser → NestJS :50051 (Connect protocol, binary protobuf over HTTP/1.1 or HTTP/2, no proxy)
```

| `packages/sdk/src/`              | Content                                                                                               |
| -------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `gen/`                           | buf-generated proto types (`make proto`)                                                              |
| `client/`                        | Connect RPC transport and typed service clients                                                       |
| `rest/`                          | REST helpers                                                                                          |
| `realtime/`                      | Event stream and presence (`@tropis/sdk/realtime`)                                                    |
| `mock/`                          | The backend in the page, for this workspace (`@tropis/sdk/mock`)                                      |
| `signing/`, `server/`            | Request signing for servers (`@tropis/sdk/server`); a browser app may not import it (`no-server-sdk`) |
| `tracking/`                      | Tracking SDK — batches events, flushes via `navigator.sendBeacon`                                     |
| `auth/`, `errors/`               | Token handling, typed errors                                                                          |
| `trace/`                         | The `traceparent` each call sends                                                                     |
| `client-version.ts`              | The app version each call names (`MIN_CLIENT_VERSIONS`)                                               |
| `api.ts`, `admin.ts`, `index.ts` | `createApi` facade, `createAdminApi` for the admin tier, and exports                                  |

### Forms convention (react-hook-form + zod)

Forms use `useZodForm(schema)` from `src/lib/forms.ts`; reference:
`features/auth/components/LoginForm.tsx`. Why this pairing and the
accessible-error pattern:
[tech-decisions.md → react-hook-form + zod](tech-decisions.md#react-hook-form--zod-forms).

### Images

Every `<img>` gets `loading="lazy"`, explicit `width`/`height` (prevents layout
shift), and meaningful `alt` text (translated via i18n where user-facing). The
only images are user avatars in `features/users/components/Avatar.tsx`
(32×32), served from presigned object-storage URLs at original size; image choices are
in [tech-decisions.md](tech-decisions.md).

### Placement rules (frontend mirror of the backend three-tier rule)

| Tier | Location                      | When                                          |
| ---- | ----------------------------- | --------------------------------------------- |
| 1    | `features/<name>/components/` | Component used by exactly one feature         |
| 2    | `src/components/`             | Presentational component used by 2+ features  |
| 3    | `packages/`                   | Shared with other apps (SDK/shared contracts) |

### One-way dependency rules

Config: `apps/frontend/helm/.dependency-cruiser.cjs`; `pnpm lint:arch`, run in
the frontend CI job after Lint. All `error` severity; the only carve-out is
`src/lib/utils.ts` in `shared-components-are-presentational`.

- `no-circular` — no runtime dependency cycles anywhere.
- `only-main-imports-app` — `app/` is the composition root; only `main.tsx` imports it.
- `features-not-into-pages-or-app` — pages compose features, never the reverse.
- `no-cross-feature-imports` — features are independent verticals; shared UI is promoted to `src/components/`, shared logic to `lib/`/`state/`.
- `feature-internals-are-private` — everything outside a feature imports it via its `index.ts` barrel, or its `api/keys.ts` to invalidate its data without loading it.
- `shared-components-are-presentational` — `src/components/` may not import features, pages, state, lib or app (props only). Sole exception: `src/lib/utils.ts` (the shadcn `cn` helper, a pure function).
- `state-not-into-ui` — state hooks/stores may wrap `lib/` API calls but never import components/features/pages/app.
- `lib-is-a-leaf` — `lib/` depends only on `packages/` (`@tropis/sdk`, `@tropis/shared`), never on any `src/` layer.

## Frontend — harbor (`apps/frontend/harbor/`)

The public site — Next.js App Router. Same layering as helm, adapted for Next.
Config: `apps/frontend/harbor/.dependency-cruiser.cjs`; `pnpm lint:arch` in CI.

```
app/           # ROUTES ONLY — pages, layouts, route handlers, metadata.
  [locale]/    #   layout.tsx and every page: /, pricing, changelog, status;
               #   [...rest] is the 404 page
  api/         #   livez (the probe), live (the stream of /status)
  robots.ts, sitemap.ts
features/      # one folder per domain feature, public surface via index.ts
  status/      #   the checks and the live answer times
  changelog/   #   GitHub's releases
  poll/        #   the question on /changelog, a Server Action
  telemetry/   #   what browsers report: page loads, vitals, errors
    server/    #   (in the first three) what runs on the server only
components/    # shared presentational components (props only); primitives go in
               #   components/ui/
lib/           # leaf: site.ts (environment), pages.ts (every page), page.ts, locale.ts,
               #   messages/ (the texts), csp.mjs, tracing.ts and
               #   trace-headers.ts (the server's spans)
instrumentation.ts  # what runs once when the server starts
middleware.ts  # language, 404, the policy of a page made per visit
cache-handler.mjs  # the pages kept in memory, each with its policy
```

Only `features/*/server/` may use the server side of `@tropis/sdk`, which signs
with a secret; those files import `server-only`, so a build with one of them in
a browser bundle fails.

**One-way dependency rules** (`error` severity):

- `no-circular` — no runtime dependency cycles.
- `nothing-imports-routes` / `features-not-into-app` — `app/` is the root;
  `features/`, `components/` and `lib/` never import it. (Colocating components
  inside a route folder is fine.)
- `no-cross-feature-imports` — features are independent verticals. Shared UI →
  `components/`; shared logic/config → `lib/`.
- `feature-internals-are-private` — import a feature only through its `index.ts`.
- `shared-components-are-presentational` — `components/` imports nothing from
  `app/`/`features/`/`lib/`.
- `lib-is-a-leaf` — `lib/` imports nothing from `app/`/`features/`/`components/`.

**SEO is server-native** (Next Metadata API, `app/robots.ts`, `app/sitemap.ts`);
and which page is rendered when: [web-quality.md](web-quality.md).

## Desktop and mobile shells

The native shells are **shells, not apps**. All features live in
`apps/frontend/helm` (rendered identically in browser, mobile and desktop); the
shells only package that build and expose native capabilities. Build steps:
[deployment.md](deployment.md).

```
apps/desktop/                 # Tauri v2 (full rules in apps/desktop/README.md)
├── package.json              # only the Tauri CLI
├── scripts/                  # this build's CSP and updater, the list of updates of a release
└── src-tauri/
    ├── tauri.conf.json       # window/bundle config, identifier; frontendDist =
    │                         #   apps/frontend/helm/dist; beforeBuildCommand builds helm
    ├── capabilities/         # deny-by-default permission grants — review like the authorization policy
    ├── src/lib.rs            # builder wiring, registers the #[tauri::command]s
    ├── src/<concern>.rs      # the native commands: secure_store, oauth, crash, update
    ├── src/main.rs
    └── icons/                # generated set (apps/desktop/README.md)

apps/frontend/helm/android/        # Capacitor Gradle project (build outputs ignored)
apps/frontend/helm/ios/            # Capacitor Xcode project (Pods ignored)
apps/frontend/helm/capacitor.config.ts
```

Hard rules:

1. **Zero business logic in any shell.** If it can be done in the web app, it
   must be done in the web app — otherwise behavior forks per platform.
2. Native commands only for what the web platform can't do (fs dialogs, tray,
   global shortcuts); each one needs the narrowest capability entry.
3. Shells consume the frontend build as-is — API endpoints come from the
   frontend's `VITE_*` env at build time.

## Naming conventions

- **Files**: kebab-case with a type suffix — `user.service.ts`,
  `create-user.dto.ts`, `event-log.schema.ts`, `analytics.constants.ts`.
- **Classes**: PascalCase — `UserService`, `CreateUserDto`.
- **Barrels**: every helm/harbor feature exposes an `index.ts`, and everything
  outside the feature imports from it, not deep paths. Backend modules are
  imported by file path; NestJS module boundaries are expressed through
  `exports` in `*.module.ts`, and a backend feature reaches a foundation
  module only through its public surface
  ([Foundation and features](#foundation-and-features)).
