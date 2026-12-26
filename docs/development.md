# Development

Everything needed to work on the foundation locally: setup, daily commands, the
container stack, how to poke each service, environment variables, local setup
tasks and troubleshooting. How the pieces fit together is in
[architecture.md](architecture.md); why each technology exists is in
[tech-decisions.md](tech-decisions.md); tests are in [testing.md](testing.md);
production, Kubernetes and native builds are in [deployment.md](deployment.md).

- [Setup](#setup)
- [Daily commands](#daily-commands)
- [Compose profiles](#compose-profiles)
- [Port map](#port-map)
- [Dev tools](#dev-tools)
- [Service reference](#service-reference)
- [Environment variables](#environment-variables)
- [Local setup tasks](#local-setup-tasks)
- [Troubleshooting](#troubleshooting)

## Setup

### Prerequisites

| Tool                   | Version                                                   | Install / notes                                                                     |
| ---------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Docker Desktop         | recent, **8 GB+** memory allocated (Settings → Resources) | Docker Compose v2 (`docker compose`) is required                                    |
| Node.js                | **≥ 22** (`.nvmrc` pins 22)                               | `nvm install 22 && nvm use`                                                         |
| pnpm                   | 10 (`packageManager` pins `pnpm@10.33.0`)                 | `corepack enable`                                                                   |
| Rust (optional)        | 1.100 (`rust-toolchain.toml`; rustup installs it)         | [rustup.rs](https://rustup.rs) — only for `services/rust/keys/` and `apps/desktop/` |
| Android Studio / Xcode | —                                                         | only for the mobile shells — see [deployment.md](deployment.md) for native builds   |

### First run

```bash
git clone <this-repo> && cd <repo>
nvm use                                        # Node 22 from .nvmrc
make start                                     # everything below, then stays up in watch mode
```

`make start` runs these, which you can also run one at a time:

| Step           | What it does                                                                                                                                                                           |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `make install` | `pnpm install`, builds the shared packages, creates `apps/backend/.env` and `apps/frontend/helm/.env` from the examples                                                                |
| `make up-wait` | core + every profile the backend needs, until all are healthy (the first run pulls the images)                                                                                         |
| `make migrate` | the schema of MongoDB, PostgreSQL, ClickHouse and, when on, Neo4j                                                                                                                      |
| `make dev`     | the backend, every role in one process (:3100 REST/WS, :50051/:50071/:50061 RPC, :9464 ops), and helm (:5173), in watch mode                                                           |
| `make seed`    | with `make dev` up: tenant dev, admin@example.com (admin), operator@example.com (operator), 20 demo users (role: member), ~50 analytics events, a week of visits, a few points ledgers |

The [weekly run](../.github/workflows/first-run.yml) does this on a machine that has nothing
and writes how long each step took into its summary: 131 seconds from the
clone to a signed-in console on a GitHub runner (2026-12-24), 62 of them for
the datastores, whose images it downloads: a slower connection takes longer.

**Success check:** open http://localhost:5173, log in with `admin@example.com` /
`Password123!`, and the Analytics dashboard loads; the Users page lists the
seeded users. `curl -s http://localhost:9464/readyz` and
`http://localhost:3100/api/health` return 200 once the dependencies the role
requires are up (under `make dev`: `documents`, `kv`, `lock`, `dedup`, `policy`,
`messaging`, `consumers`, `jobs`); the console's System page lists every
capability, with the adapter in use. Pulsar and
Elasticsearch are the slowest to start. If something fails, see [Troubleshooting](#troubleshooting).

What runs where:

- `make dev` (= `pnpm dev`) runs the backend (`nest start --watch`, entry
  `src/roles/all/main.ts`: the `all` role, so every role runs in
  one process) and **helm** (the console, `vite`), together. Deployments run
  each role as its own process ([architecture.md](architecture.md#backend-roles));
  to run one locally, `pnpm --filter @tropis/backend build` and then
  `pnpm --filter @tropis/backend start:<role>` (give each its own `OPS_PORT`
  when running several).
- **harbor**, the public Next.js site, is not part of `pnpm dev`:
  `pnpm --filter @tropis/harbor dev` → http://localhost:4000.
- The MongoDB replica set, Vault secrets and the object-store bucket are created
  automatically (init scripts, one-shot containers and backend startup).

Next: [architecture.md](architecture.md) (what you just started),
[project-structure.md](project-structure.md) (where code goes).

## Daily commands

### Make targets

`make help` lists every target. `COMPOSE` below means
`docker compose -f infra/docker/docker-compose.yml`.

| Target                                                                                                   | What it does                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `make start`                                                                                             | from a fresh clone to a console with data: the steps of [First run](#first-run)                                                                                                                                                                                                                                    |
| `make install`                                                                                           | `pnpm install`, build the shared packages, create `apps/backend/.env` and `apps/frontend/helm/.env` if missing                                                                                                                                                                                                     |
| `make dev`                                                                                               | backend + helm in watch mode (`pnpm dev`)                                                                                                                                                                                                                                                                          |
| `make up`                                                                                                | core + every profile the backend requires (`relational`, `search`, `olap`, `objects`, `workflow`, `secrets`, `kv-scale`)                                                                                                                                                                                           |
| `make up-wait`                                                                                           | `make up`, then wait until every service is healthy                                                                                                                                                                                                                                                                |
| `make up-core`                                                                                           | core only (`mongodb`, `redis`, `pulsar`, `mailpit`); the backend does not boot on it alone                                                                                                                                                                                                                         |
| `make up-graph` / `up-kafka` / `up-stream` / `up-lakehouse` / `up-keys` / `up-obs`                       | core + that profile (`up-keys` builds the image)                                                                                                                                                                                                                                                                   |
| `make up-orchestration` / `up-lineage`                                                                   | Airflow beside the lake / the lake with Airflow and Marquez — see [The lake](#the-lake)                                                                                                                                                                                                                            |
| `make data-tour`                                                                                         | a guided walk through the [lake](#the-lake), with data to look at (Docker needs 14 GB)                                                                                                                                                                                                                             |
| `make up-tools`                                                                                          | the `make up` stack + `tools`                                                                                                                                                                                                                                                                                      |
| `make up-all`                                                                                            | every profile                                                                                                                                                                                                                                                                                                      |
| `make down`                                                                                              | stop and remove the containers of every profile                                                                                                                                                                                                                                                                    |
| `make logs [SERVICE=<name>]`                                                                             | follow compose logs (all services, or one)                                                                                                                                                                                                                                                                         |
| `make seed`                                                                                              | register tenant `dev` (self sign-up on), sign up `admin@example.com` and `operator@example.com` and grant them `admin` and `operator` in MongoDB, then as that admin create 20 demo users and ~50 analytics events through the running backend (RPC), and send seven days of visits to `POST /api/v1/track`        |
| `make promote-admin EMAIL=<email>`                                                                       | grant `admin` directly in MongoDB (tenant `TENANT_ID`, `dev` when unset); the backend must run to find the id of an email, `USER_ID=<id>` does without; effective on the account's next request                                                                                                                    |
| `make promote-operator EMAIL=<email>`                                                                    | the same for `operator`, the platform's role: every tenant and the dead work                                                                                                                                                                                                                                       |
| `make policy`                                                                                            | test the authorization policy and compile it into the backend (needs Docker) — see [Authorization policy](#authorization-policy)                                                                                                                                                                                   |
| `make tenant-create ID=<id> NAME=<name> [SELF_SIGNUP=true] [STATUS=active\|suspended] [REGION=<region>]` | register or update a tenant through the admin RPC, as an operator; `BOOTSTRAP=true` writes the first one to MongoDB — see [Adding a tenant](#adding-a-tenant)                                                                                                                                                      |
| `make migrate`                                                                                           | bring MongoDB, PostgreSQL, ClickHouse and, when on, Neo4j to the current schema (`STATUS=1` only lists): [Migrations](#migrations)                                                                                                                                                                                 |
| `make test` / `test-int` / `test-e2e`                                                                    | unit / integration / full-stack E2E — see [testing.md](testing.md)                                                                                                                                                                                                                                                 |
| `make test-visual` / `test-site`                                                                         | the console's screens against their pictures / the built public site in a browser — see [testing.md](testing.md)                                                                                                                                                                                                   |
| `make load-test` / `load-steps`                                                                          | k6 scenarios in Docker against `localhost:3100` / how far one instance goes — see [load/README.md](../load/README.md)                                                                                                                                                                                              |
| `make lint` / `make build`                                                                               | `pnpm -r lint` / `pnpm -r build`                                                                                                                                                                                                                                                                                   |
| `make proto`                                                                                             | regenerate the protobuf + Connect types (`buf generate` → `src/gen` of `packages/sdk`, `apps/backend` and `packages/contracts-events`) and the partner OpenAPI (`docs/api/`, made by a remote plugin, so it needs the network) with the buf version pinned in `packages/sdk` (the one CI runs)                     |
| `make backup` / `make restore TS=<ts>`                                                                   | dump / restore MongoDB + PostgreSQL + ClickHouse under `./backups/` (restore is destructive)                                                                                                                                                                                                                       |
| `make rust-build` / `make rust-test`                                                                     | build / fmt + clippy + test the Cargo workspace at the repo root (`services/rust/*`)                                                                                                                                                                                                                               |
| `make android` / `make desktop`                                                                          | Capacitor Android sync / Tauri desktop bundle — see [deployment.md](deployment.md)                                                                                                                                                                                                                                 |
| `make kind` / `kind-data` / `kind-open` / `kind-down`                                                    | everything in a local cluster / the data platform in it / open the console and the site / delete it — see [deployment.md](deployment.md#local-kubernetes-kind)                                                                                                                                                     |
| `make k8s` / `make k8s-ui`                                                                               | k9s / Headlamp for the local `kind-tropis` cluster — see [deployment.md](deployment.md)                                                                                                                                                                                                                            |
| Dev-tool targets                                                                                         | `api-key-create`, `auth-keys`, `pulsar-tail`, `pulsar-send`, `realtime-listen`, `outbox-status`, `outbox-dead`, `outbox-redrive`, `outbox-skip`, `projection-rebuild`, `jobs-dlq`, `jobs-dlq-replay`, `messaging-dlq`, `messaging-dlq-redrive`, `sdk-repl`, `symbolicate`, `wf-demo` — see [Dev tools](#dev-tools) |

### Root pnpm scripts

```bash
pnpm dev          # backend + helm (same as make dev)
pnpm backend      # backend only (all roles) → http://localhost:3100/api
pnpm frontend     # helm only     → http://localhost:5173
pnpm build        # pnpm -r build
pnpm test         # pnpm -r test (Jest in the backend, Vitest in the frontends)
pnpm lint         # pnpm -r lint
pnpm docker:up    # docker compose up -d (core)
pnpm docker:down  # docker compose down
pnpm docker:logs  # docker compose logs -f
pnpm docker:ps    # docker compose ps
```

Stop dev servers with `Ctrl+C`, not `Ctrl+Z`: `Ctrl+Z` suspends the process and
it keeps holding its port.

## Compose profiles

Services without a profile are **core**: what the foundation needs to
authenticate a user and publish an event. Every other capability sits behind a
profile named after its responsibility. `make up` starts core plus every
profile the backend currently requires (`BACKEND_PROFILES` in the `Makefile`),
which is enough for `make dev`, login and the users page. A plain
`docker compose up -d` (`make up-core`, `pnpm docker:up`) starts core only, and
the backend does not boot on core alone.

| Profile         | Start with              | Services (compose service names)                                                                                                                                                                                                    | Memory       |
| --------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| _(core)_        | `make up-core`          | `mongodb`, `redis`, `pulsar`, `mailpit`                                                                                                                                                                                             | 0.5–1.1 GB   |
| `relational`    | `make up`               | `postgres`                                                                                                                                                                                                                          | 0.1          |
| `search`        | `make up`               | `elasticsearch`                                                                                                                                                                                                                     | 1.0          |
| `olap`          | `make up`               | `clickhouse`                                                                                                                                                                                                                        | 0.7–1        |
| `objects`       | `make up`               | `seaweedfs`                                                                                                                                                                                                                         | 0.4          |
| `workflow`      | `make up`               | `temporal`, `postgresql-temporal`                                                                                                                                                                                                   | 0.5          |
| `secrets`       | `make up`               | `vault`, `vault-init` (one-shot)                                                                                                                                                                                                    | 0.3          |
| `kv-scale`      | `make up`               | `aerospike`                                                                                                                                                                                                                         | 0.3          |
| `graph`         | `make up-graph`         | `neo4j`; the backend uses it with `GRAPH_ADAPTER=neo4j` (who invited whom)                                                                                                                                                          | 0.5          |
| `kafka`         | `make up-kafka`         | `kafka`                                                                                                                                                                                                                             | 0.5          |
| `stream`        | `make up-stream`        | `flink-jobmanager`, `flink-taskmanager`; the job owns OLAP writes only with `STREAM_ENGINE=flink` ([Flink](#flink))                                                                                                                 | 2.2          |
| `lakehouse`     | `make up-lakehouse`     | `polaris`, `polaris-db`, `trino`, `seaweedfs`, `clickhouse`, `flink-*`, `kafka`, `schema-registry`, `debezium`; one-shots `polaris-bootstrap`, `polaris-init`, `lake-tables`, `cdc-topics`, `debezium-init` ([the lake](#the-lake)) | 7            |
| `orchestration` | `make up-orchestration` | `airflow`, `airflow-db`, `spark`, `lake-metrics`; its tasks need the `lakehouse` profile                                                                                                                                            | 1.5, a run 3 |
| `lineage`       | `make up-lineage`       | `marquez`, `marquez-web`, `marquez-db`; the command starts the `lakehouse` and `orchestration` profiles too and makes them report                                                                                                   | 0.6          |
| `keys`          | `make up-keys`          | `keys` (Rust gRPC, holds the private keys; used with `KEYS_ADAPTER=native`) — see [services/rust/keys/README.md](../services/rust/keys/README.md)                                                                                   | < 0.1        |
| `observability` | `make up-obs`           | `otel-collector`, `jaeger`, `loki`, `prometheus`, `alertmanager`, `grafana`                                                                                                                                                         | 0.6          |
| `tools`         | `make up-tools`         | `grpcui`, `pulsar-manager`, `redisinsight`, `mongo-express`, `pgadmin`, `kibana`, `clickhouse-ui`, `superset`, `temporal-ui`, `dozzle`                                                                                              | 2.2          |

- Memory is what the containers used at rest, in GB (Docker Desktop on an M-series
  Mac). Give Docker about a third more than the sum, and the machine as much again
  as Docker for the editor, browser and `make dev`:

  | To run                                        | At rest | Docker | Machine |
  | --------------------------------------------- | ------- | ------ | ------- |
  | `make up`: every feature of the app           | 5       | 8      | 16      |
  | `make up-lakehouse`                           | 8       | 11     | 24      |
  | … and `make up-orchestration`, one of the UIs | 10      | 14     | 32      |
  | `make up-all`                                 | 17      | 24     | 48      |

- `make up-all` enables every profile; on 32 GB start the ones you need.
- Images are pinned to explicit versions (only the `tools` UIs follow
  `latest`), so a fresh clone runs what the repo was tested with. SeaweedFS is a
  local and test stand-in only: production object storage is managed S3
  ([deployment.md](deployment.md)).
- Datastores and engines carry healthchecks, and services that need another
  one wait for it (`depends_on` with `condition: service_healthy`).
  `docker compose ... up -d --wait <services>` blocks until they are healthy;
  leave out the one-shot `vault-init`, which exits when done and which `--wait`
  reports as a failure (`make test-e2e` does this).
- One profiled service on its own:
  `docker compose -f infra/docker/docker-compose.yml --profile tools up -d kibana`.
- List a profile's services:
  `docker compose -f infra/docker/docker-compose.yml --profile <name> config --services`.
- Background reading per technology: [tech-decisions.md](tech-decisions.md);
  the tracing and metrics pipeline: [architecture.md](architecture.md#observability).

## Port map

Host ports as published by `infra/docker/docker-compose.yml` and the app
defaults. "Profile" is blank for core services and the app itself. Every
Compose port binds to `127.0.0.1` only: the datastores run without
authentication and Vault with a fixed dev token, so nothing is
reachable from the network.

| Service                       | Host port        | Profile         | URL / notes                                                                                                                                                        |
| ----------------------------- | ---------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| helm (Vite dev server)        | 5173             |                 | http://localhost:5173                                                                                                                                              |
| harbor (Next.js dev/start)    | 4000             |                 | http://localhost:4000                                                                                                                                              |
| Backend HTTP                  | 3100             |                 | http://localhost:3100/api                                                                                                                                          |
| Backend realtime              | 3100             |                 | Event stream `/api/realtime/events` and Socket.IO `/ws` on the HTTP port                                                                                           |
| Swagger UI                    | 3100             |                 | http://localhost:3100/api/docs (not mounted when `NODE_ENV=production`)                                                                                            |
| Backend ops port              | 9464             |                 | `/livez`, `/readyz` (503 until boot finishes, while a dependency the role requires is down, and during shutdown), `/metrics` (Prometheus); every role (`OPS_PORT`) |
| Bull Board                    | 3100             |                 | http://localhost:3100/api/queues (`make dev` only: the `all` role, outside production, from localhost)                                                             |
| Backend RPC (public tier)     | 50051            |                 | `tropis.<domain>.v1` over Connect, gRPC and gRPC-Web; helm and grpcui target it                                                                                    |
| Backend RPC (admin tier)      | 50071            |                 | `tropis.<domain>.admin.v1` over the same protocols; the console's users, points, exports, operations and stack pages; the tenant, API key and dead-work tools      |
| Backend RPC (internal tier)   | 50061            |                 | `tropis.<domain>.internal.v1`; needs a caller token (`SERVICE_TOKEN` or `SERVICE_CALLER_TOKENS`) — see [api-conventions.md](api-conventions.md)                    |
| Keys (Rust gRPC) / metrics    | 50052 / 9465     | `keys`          | `tropis.keys.internal.v1` / its `/metrics`                                                                                                                         |
| Neo4j Browser / Bolt          | 7474 / 7687      | `graph`         | http://localhost:7474 — used with `GRAPH_ADAPTER=neo4j`                                                                                                            |
| Kafka                         | 9092             | `kafka`         | single-node KRaft; used with `MESSAGING_ADAPTER=kafka`                                                                                                             |
| MongoDB                       | 27018            |                 | container port 27017 (`27018:27017`)                                                                                                                               |
| PostgreSQL (pgvector)         | 5432             | `relational`    | user `tropis`, password `tropis_dev_password`, db `tropis`                                                                                                         |
| Redis                         | 6379             |                 | also backs BullMQ                                                                                                                                                  |
| ClickHouse HTTP / native      | 8123 / 9000      | `olap`          | user `tropis_app` as the backend does, `default` for the rest; database `logs`                                                                                     |
| Aerospike                     | 3000, 3001, 3003 | `kv-scale`      | client / fabric / info                                                                                                                                             |
| Pulsar binary / HTTP admin    | 6650 / 8080      |                 | admin port also serves broker metrics                                                                                                                              |
| Elasticsearch                 | 9200             | `search`        | security disabled                                                                                                                                                  |
| SeaweedFS S3 API / Admin      | 9900 / 9902      | `objects`       | http://localhost:9902 — `tropis` / `tropis_dev_password`                                                                                                           |
| Mailpit SMTP / Web UI         | 1025 / 8025      |                 | http://localhost:8025                                                                                                                                              |
| Vault                         | 8200             | `secrets`       | http://localhost:8200 — dev root token `dev-root-token`                                                                                                            |
| Temporal gRPC                 | 7233             | `workflow`      | the backend's client and in-process worker connect here                                                                                                            |
| Flink Web UI                  | 8081             | `stream`        | http://localhost:8081                                                                                                                                              |
| Trino SQL / Web UI            | 8090             | `lakehouse`     | http://localhost:8090, any user name                                                                                                                               |
| Kafka Connect REST (Debezium) | 8083             | `lakehouse`     | http://localhost:8083/connectors                                                                                                                                   |
| Airflow                       | 8088             | `orchestration` | http://localhost:8088, no login                                                                                                                                    |
| Marquez                       | 3300             | `lineage`       | http://localhost:3300 — what each table was made from                                                                                                              |
| Polaris (Iceberg REST)        | 8182             | `lakehouse`     | `root` / `polaris_dev_secret`                                                                                                                                      |
| OTel Collector gRPC / HTTP    | 4317 / 4318      | `observability` | the backend sends traces to `:4318/v1/traces`                                                                                                                      |
| OTel Collector, browsers      | 4319             | `observability` | the console and the site send their telemetry here (`VITE_OTLP_URL`, `OTLP_BROWSER_URL`)                                                                           |
| OTel Collector metrics        | 8888 / 8889      | `observability` | self-metrics / exported app metrics (Prometheus scrapes both in-network)                                                                                           |
| Jaeger UI                     | 16686            | `observability` | http://localhost:16686                                                                                                                                             |
| Prometheus                    | 9090             | `observability` | http://localhost:9090                                                                                                                                              |
| Alertmanager                  | 9093             | `observability` | http://localhost:9093                                                                                                                                              |
| Grafana                       | 3101             | `observability` | http://localhost:3101 — `admin` / `admin` (container 3000; host 3000 is Aerospike)                                                                                 |
| grpcui                        | 8084             | `tools`         | http://localhost:8084                                                                                                                                              |
| Pulsar Manager UI / API       | 9527 / 7750      | `tools`         | http://localhost:9527                                                                                                                                              |
| RedisInsight                  | 5540             | `tools`         | http://localhost:5540                                                                                                                                              |
| mongo-express                 | 8085             | `tools`         | http://localhost:8085 — no basic auth                                                                                                                              |
| pgAdmin                       | 5050             | `tools`         | http://localhost:5050 — desktop mode, no login                                                                                                                     |
| Kibana                        | 5601             | `tools`         | http://localhost:5601                                                                                                                                              |
| CH-UI                         | 8124             | `tools`         | http://localhost:8124 — connect to `http://localhost:8123`, user `default`                                                                                         |
| Superset                      | 3200             | `tools`         | http://localhost:3200 — the Product overview dashboard, over ClickHouse (admin / tropis_dev_password)                                                              |
| Temporal Web UI               | 8233             | `tools`         | http://localhost:8233                                                                                                                                              |
| Dozzle                        | 9999             | `tools`         | http://localhost:9999 — live container logs                                                                                                                        |

BullMQ and realtime need no extra containers: BullMQ uses Redis on 6379 and
the event stream and Socket.IO run on the backend's HTTP server. Temporal uses two `workflow`
containers: `temporal` (server) and `postgresql-temporal` (its own Postgres, no host port);
its web UI (`temporal-ui`) is in `tools`.

## Dev tools

Technology → tool → how to open it. Each tool's own UI explains the rest.
Custom CLI tools live in `devtools/` — see [devtools/README.md](../devtools/README.md)
for how to add one.

| Technology               | Tool                          | How                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------ | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| REST API                 | Swagger UI                    | `make dev` → http://localhost:3100/api/docs                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| gRPC                     | grpcui                        | `make dev`, then `make up-tools` → http://localhost:8084                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| gRPC                     | grpcurl / Postman             | `grpcurl -plaintext localhost:50051 list` (Postman: enable "server reflection") — see [gRPC](#grpc)                                                                                                                                                                                                                                                                                                                                                                                                    |
| Pulsar (browse)          | Pulsar Manager                | `make up-tools` → http://localhost:9527 — see [Pulsar](#pulsar)                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Pulsar (tail/send)       | pulsar-client CLI             | `make pulsar-tail TOPIC=user-events` · `make pulsar-send TOPIC=user-events MSG='{"a":1}'`                                                                                                                                                                                                                                                                                                                                                                                                              |
| Realtime                 | realtime-listen (devtools)    | `make realtime-listen` — prints every pushed event and who is online                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Outbox                   | outbox-status (devtools)      | `make outbox-status` — counts by status + oldest open rows, straight from MongoDB                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Outbox DEAD rows         | outbox-dead (devtools)        | needs `make dev` and `make seed` ([dead work](#dead-work)); `make outbox-dead` lists them; `make outbox-redrive ID=<row id>` / `make outbox-skip ID=<row id>` (or `AGGREGATE=<id>`) release the aggregate                                                                                                                                                                                                                                                                                              |
| BullMQ DLQ               | jobs-dlq (devtools)           | `make jobs-dlq` lists dead-lettered jobs; `make jobs-dlq-replay ID=<dlq job id>` retries the source job and removes the entry                                                                                                                                                                                                                                                                                                                                                                          |
| Pulsar DLQ               | messaging-dlq (devtools)      | `make messaging-dlq [TOPIC=<topic>] [SUB=<subscription>]` lists the messages given up on, as the console's Operations page does; `make messaging-dlq-redrive TOPIC=<topic> SUB=<subscription> [COUNT=n]` republishes the oldest `n` (default 1) to `<topic>` with their properties and key, then drops them from the DLQ. Only `<subscription>` handles them again. Consumers dedup on the event id, so redriving an event that was handled changes nothing. Pulsar only: with Kafka use its own tools |
| Read models              | projection-rebuild (devtools) | `make projection-rebuild PROJECTION=user-search\|user-similarity\|membership-graph [TENANT=<id>]` writes it again from MongoDB, in the background ([how](architecture.md#rebuilding-a-read-model))                                                                                                                                                                                                                                                                                                     |
| SDK (`@tropis/sdk`)      | REPL (devtools)               | `make sdk-repl` — `api` facade preloaded and logged in as `admin@example.com` (admin after `make seed`), so `await api.admin.listUsers()` works                                                                                                                                                                                                                                                                                                                                                        |
| Temporal                 | Temporal Web UI               | `make up-tools` → http://localhost:8233 · `make wf-demo` — see [Temporal](#temporal)                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Flink                    | Flink Web UI                  | `make up-stream` → http://localhost:8081                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Email                    | Mailpit                       | `make up` → http://localhost:8025                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Redis                    | RedisInsight                  | `make up-tools` → http://localhost:5540                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| MongoDB                  | mongo-express                 | `make up-tools` → http://localhost:8085                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ClickHouse               | CH-UI / Superset              | `make up-tools` → http://localhost:8124 (CH-UI) · http://localhost:3200 (Superset)                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Elasticsearch            | Kibana                        | `make up-tools` → http://localhost:5601                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| PostgreSQL               | pgAdmin                       | `make up-tools` → http://localhost:5050                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Object storage           | SeaweedFS admin page          | `make up` → http://localhost:9902 (`tropis` / `tropis_dev_password`)                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Secrets                  | Vault UI                      | `make up` → http://localhost:8200 (token `dev-root-token`)                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Policy (authz)           | `make policy`                 | tests the rules and compiles them — see [Authorization policy](#authorization-policy)                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Tracing                  | Jaeger                        | `make up-obs` → http://localhost:16686                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Metrics                  | Prometheus / Grafana          | `make up-obs` → http://localhost:9090 · http://localhost:3101                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Alerting                 | Alertmanager                  | `make up-obs` → http://localhost:9093                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Containers / logs        | Dozzle                        | `make up-tools` → http://localhost:9999                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| BullMQ queues + DLQ      | Bull Board                    | `make dev` → http://localhost:3100/api/queues — inspect and retry jobs, inspect `dead-letter` jobs (replay them with `make jobs-dlq-replay`)                                                                                                                                                                                                                                                                                                                                                           |
| Load testing             | k6                            | `make load-test`, `make load-steps` (stack up + seeded — see [load/README.md](../load/README.md))                                                                                                                                                                                                                                                                                                                                                                                                      |
| Admin and operator roles | promote (devtools)            | `make promote-admin EMAIL=<email>` · `make promote-operator EMAIL=<email>` (effective on the next request)                                                                                                                                                                                                                                                                                                                                                                                             |
| Tenants                  | tenant-create (devtools)      | `make tenant-create ID=<id> NAME=<name> [SELF_SIGNUP=true]` — see [Adding a tenant](#adding-a-tenant)                                                                                                                                                                                                                                                                                                                                                                                                  |
| Partner API keys         | api-key-create (devtools)     | `make api-key-create NAME=<partner> [SCOPES=tracking:write] [DAYS=<n>] [PER_MINUTE=<n>]` — prints the secret once                                                                                                                                                                                                                                                                                                                                                                                      |
| Session and data keys    | auth-keys (devtools)          | `make auth-keys` — prints a new set for `.env`                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Console errors           | symbolicate (devtools)        | `pbpaste \| make symbolicate [MAPS=<dir>]` — the source lines of a minified stack                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Local Kubernetes         | k9s / Headlamp                | `make k8s` / `make k8s-ui` (needs the `kind-tropis` cluster — see [deployment.md](deployment.md))                                                                                                                                                                                                                                                                                                                                                                                                      |

**gRPC reflection** powers grpcui, grpcurl and Postman discovery without proto
files. It is on whenever `NODE_ENV` is not `production`; in production it is off
unless `GRPC_REFLECTION=true`. Every listener (:50051, :50071 and :50061) shares the gate
because reflection reveals the whole schema (`apps/backend/src/config/grpc-reflection.ts`).

The `grpcui` container targets the backend on the host
(`host.docker.internal:50051`): start the backend before bringing up `tools`, or
restart the container afterwards
(`docker compose -f infra/docker/docker-compose.yml restart grpcui`).

### Dead work

`outbox-dead`, `outbox-redrive`, `outbox-skip`, `jobs-dlq`, `jobs-dlq-replay`,
`messaging-dlq` and `messaging-dlq-redrive` call `OpsAdminService` on the admin
listener as an operator, so every redrive and skip is authorized and audited.
Locally they need `make dev` running and `make seed` done. Against another
environment set:

| Variable                               | Default                                             |
| -------------------------------------- | --------------------------------------------------- |
| `OPERATOR_EMAIL` / `OPERATOR_PASSWORD` | `operator@example.com` / `Password123!`             |
| `TENANT_ID`                            | `dev`, the tenant the operator signs in to          |
| `RPC_URL` / `ADMIN_RPC_URL`            | `http://localhost:50051` / `http://localhost:50071` |
| `HEALTH_URL`                           | `http://localhost:3100/api/health`                  |

## Service reference

Containers are named `tropis_<service>` with hyphens turned into underscores
(`pulsar-manager` → `tropis_pulsar_manager`). The exceptions are
`tropis_otel` (`otel-collector`), `tropis_flink_jm` / `tropis_flink_tm`
(`flink-jobmanager` / `flink-taskmanager`) and `tropis_temporal_postgres`
(`postgresql-temporal`). `docker ps` shows them all.

### Docker

```bash
# Start / stop
docker compose -f infra/docker/docker-compose.yml up -d                     # core
docker compose -f infra/docker/docker-compose.yml restart <service>
make down                                                                   # every profile
docker compose -f infra/docker/docker-compose.yml --profile keys rm -sf keys # one service of a profile
docker compose -f infra/docker/docker-compose.yml --profile '*' down -v     # every profile, and wipe all volumes

# Status and logs
docker compose -f infra/docker/docker-compose.yml ps
docker logs -f tropis_pulsar            # follow
docker logs --tail 50 tropis_pulsar     # last 50 lines

# Individual services
docker compose -f infra/docker/docker-compose.yml up -d mongodb redis clickhouse postgres elasticsearch
docker compose -f infra/docker/docker-compose.yml stop pulsar
docker compose -f infra/docker/docker-compose.yml rm -f pulsar && \
  docker compose -f infra/docker/docker-compose.yml up -d pulsar        # recreate fresh
```

### Processes and ports

```bash
ps aux | grep node
lsof -i :3100                                                     # who owns a port
kill -9 $(lsof -ti :3100 -ti :50051 -ti :50061 -ti :50071 -ti :9464 -ti :5173) 2>/dev/null   # free the dev ports
```

### Pulsar

```bash
make pulsar-tail TOPIC=user-events                       # tail a topic live (Ctrl-C to stop)
make pulsar-send TOPIC=user-events MSG='{"hello":"world"}'
```

Pulsar Manager (`tools`) needs an admin account on first use:

```bash
CSRF_TOKEN=$(curl -s http://localhost:7750/pulsar-manager/csrf-token)
curl -X PUT http://localhost:7750/pulsar-manager/users/superuser \
  -H "X-XSRF-TOKEN: $CSRF_TOKEN" \
  -H "Cookie: XSRF-TOKEN=$CSRF_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"admin","password":"admin123","description":"admin","email":"admin@local.dev"}'
```

Then log in at http://localhost:9527 with `admin` / `admin123` and add an
environment with Service URL `http://pulsar:8080` (the compose service name —
Pulsar Manager runs inside the Docker network).

### Redis

Every cache, kv, lock, ratelimit and dedup key follows the keyspace
`{app}:{env}:{t.<tenantId>|global}:{capability}:{module}:{name}:{version}[:id]`
(`KEYSPACE_APP` / `KEYSPACE_ENV`), built only by `defineKey()` in the owning
module's `constants/` (rules: `apps/backend/src/kernel/keyspace/keyspace.ts`).

```bash
docker exec -it tropis_redis redis-cli                                                   # interactive shell
docker exec -it tropis_redis redis-cli --scan --pattern 'tropis:development:t.dev:*'      # every key of tenant dev
docker exec -it tropis_redis redis-cli GET 'tropis:development:t.dev:cache:user:profile:v1:<userId>'   # cached user (300s TTL)
docker exec -it tropis_redis redis-cli --scan --pattern 'tropis:development:jobs:*'   # BullMQ keys
```

**RedisInsight** (http://localhost:5540, `tools`): "Add Redis Database" with host
`redis`, port `6379` — the Docker service name, because RedisInsight runs in the
Docker network.

### PostgreSQL

```bash
docker exec -it tropis_postgres psql -U tropis -d tropis
```

The vector capability stores embeddings in `vector_embeddings` (384
dimensions, keyed by `tenant_id, collection, id`, under tenant row-level
security); the user module writes collection `user-profile`. `psql` as the
`tropis` superuser bypasses row-level security, so filter by tenant yourself:

```sql
SELECT id, embedding <=> (SELECT embedding FROM vector_embeddings
                          WHERE tenant_id = 'dev' AND collection = 'user-profile' AND id = '<userId>') AS distance
FROM vector_embeddings
WHERE tenant_id = 'dev' AND collection = 'user-profile'
ORDER BY distance
LIMIT 5;
```

**pgAdmin** (http://localhost:5050, `tools`) runs in desktop mode, so there is
no login. Register a server with host `postgres`, port `5432`, user `tropis`,
password `tropis_dev_password`.

Schema tooling: [Migrations](#migrations).

### MongoDB

```bash
docker exec -it tropis_mongodb mongosh tropis
docker exec tropis_mongodb mongosh --quiet --eval 'rs.status().ok'   # replica set health
```

From the host use port 27018 with `directConnection=true` (see
[Environment variables](#environment-variables)). **mongo-express**
(http://localhost:8085, `tools`) browses every collection.

### Elasticsearch

```bash
curl 'http://localhost:9200/_cluster/health?pretty'
curl 'http://localhost:9200/_cat/indices?v'
curl -X GET 'http://localhost:9200/users/_search?pretty' \
  -H 'Content-Type: application/json' \
  -d '{"query": {"match_all": {}}}'
```

**Kibana** (http://localhost:5601, `tools`) has security disabled.

### Object storage (SeaweedFS)

Admin page: http://localhost:9902 (`tropis` / `tropis_dev_password`), with a file
browser for the buckets. The backend creates the `app-uploads` bucket on startup
if it is missing. Any S3 client works against port 9900:

```bash
export AWS_ACCESS_KEY_ID=tropis AWS_SECRET_ACCESS_KEY=tropis_dev_password AWS_REGION=us-east-1
aws --endpoint-url http://localhost:9900 s3 ls                                 # buckets
aws --endpoint-url http://localhost:9900 s3 cp ./myfile.pdf s3://app-uploads/  # upload
aws --endpoint-url http://localhost:9900 s3 ls s3://app-uploads --recursive    # objects
```

It replaced MinIO. In a checkout from before that, set `S3_ACCESS_KEY` and
`S3_SECRET_KEY` in `apps/backend/.env` to the values above, and remove the old
container, which holds the same port: `docker rm -f tropis_minio`. Files
uploaded before stay in the volume `tropis_minio_data`, which nothing reads.

### Mailpit

Every email the backend sends in dev (SMTP `localhost:1025`) is caught; nothing
leaves the machine. Browse them at http://localhost:8025; the same port serves
its REST API (`GET /api/v1/messages`).

### ClickHouse

```bash
docker exec -it tropis_clickhouse clickhouse-client
docker exec -it tropis_clickhouse clickhouse-client \
  --query "SELECT * FROM logs.analytics_events_v2 FINAL LIMIT 10"
```

Tables come from the [migrations](#migrations), which run as `default`. The
backend signs in as `tropis_app`, with only the rights it has in production:
`infra/clickhouse/init.sql` makes that account on an empty volume. On a volume
from before it, run the file once:

```bash
docker exec -i tropis_clickhouse clickhouse-client --multiquery < infra/clickhouse/init.sql
```

**CH-UI** (http://localhost:8124) connects from the browser, so use
`http://localhost:8123` with user `default`. **Superset** (http://localhost:3200,
`admin` / `tropis_dev_password`) opens with the _Product overview_ dashboard. It reads
the `gold` tables, so it is empty until the lake's models ran once; to see it with
sixty made-up days, load `data/demo/history.sql` into Trino and run `lake_models`.
Dashboards are files in `data/superset/dashboards`, loaded at each start: export
yours from the UI and add it there, or it lives only in your volume.

### Prometheus, Grafana and Alertmanager

All three are in the `observability` profile (`make up-obs`).

- **Prometheus** (http://localhost:9090) scrapes the backend
  (`host.docker.internal:9464/metrics`, the ops port, job `nestjs`), the OTel Collector
  (`:8888`, `:8889`), the Pulsar broker (`pulsar:8080/metrics`, job `pulsar`)
  and, while their profiles run, the lake (job `lake`) and Flink (job `flink`).
  Try the query `tropis_outbox_backlog_rows`.
- **Alert rules** of the lake are in `infra/prometheus/alerts-data.yml`, those of the
  service levels (`ErrorBudgetBurnFast`, `ErrorBudgetBurnSlow`) in `slo.yml`, the rest in `alerts.yml`: instance down, no
  backend scraped at all (`BackendNotScraped`),
  event-loop lag, heap against its V8 limit (`HeapNearLimit`, from
  `tropis_process_heap_limit_bytes`), auth-failure spikes and rate limiting
  (`AuthFailureSpike`, `RateLimitingHigh`, from `tropis_errors_total`), HTTP
  and RPC error rate and p95 latency by role
  (`tropis_http_server_*`, `tropis_rpc_server_*`), outbox `dead` / `failed` /
  PENDING backlog, outbox relay stalled, consumer dead-lettering and failure
  rate (`ConsumerDeadLettering`, `ConsumerFailureRateHigh`), BullMQ jobs
  dead-lettered or left waiting (`JobsDeadLettered`, `JobsNotTaken`), audit entries
  not stored, waits for a database connection, a capability that does not answer
  (`CapabilityUnavailable`), Pulsar consumer backlog, dead-letter backlog and rate.
  What to do for each: [runbooks.md](runbooks.md).
  Check them at http://localhost:9090/alerts. The outbox rules read
  `tropis_outbox_*` from the backend; `OutboxRelayStalled` fires when
  `tropis_outbox_relay_last_poll_timestamp_seconds` is older than 60s, which
  each relay instance updates after every completed poll (also while the
  broker is down: that shows in `OutboxPendingBacklogGrowing`), or when no
  relay reports that gauge at all.
- **Alertmanager** (http://localhost:9093) routes firing alerts per
  `infra/prometheus/alertmanager.yml`. Its two Slack `api_url`s (pages and the rest) are
  placeholders; replace them with real webhooks to receive notifications.
- **Grafana** (http://localhost:3101, `admin` / `admin`) auto-provisions its
  datasources (Prometheus, Jaeger, Loki, ClickHouse via the
  `grafana-clickhouse-datasource` plugin) and four dashboards from
  `infra/grafana/dashboards/`: **Backend Overview** (ends with a
  _Reliability: Outbox & Dead Letters_ row), **Tracking & Analytics (ClickHouse)**,
  **Cost** and **Data Platform** (how fresh the lake is; filled by `lake-metrics`,
  which `make up-orchestration` starts beside `make up-lakehouse`).
- **Jaeger** (http://localhost:16686) shows the backend's traces under the
  service name `tropis-backend` (`OTEL_SERVICE_NAME`). `src/tracing.ts` loads
  the Node auto-instrumentations (HTTP, MongoDB, Redis and the rest); how the
  trace context crosses RPC, messaging, jobs and workflows:
  [architecture.md](architecture.md#observability).
- **Browser telemetry**: set `VITE_OTLP_URL=http://localhost:4319` in
  `apps/frontend/helm/.env`. Jaeger then has the console's calls as
  `tropis-helm`, each with the backend's spans under it, and Grafana's
  _Explore_ → Loki its errors: `{service_name="tropis-helm"}`. To read a
  minified stack, copy it and run `pbpaste | make symbolicate` (after
  `pnpm --filter @tropis/helm build` of the same commit).

### Flink

The cluster is in the `stream` profile (`make up-stream`). The job is
built and submitted separately; starting the containers does not run it.
Run the backend with `STREAM_ENGINE=flink`, so the Node
`AnalyticsProcessor` does not write the same table too.

```bash
bash services/flink/submit-job.sh   # build (local mvn, or a Maven container when mvn is missing) and submit
make -C services/flink submit       # the same with a local mvn
make -C services/flink test         # unit and MiniCluster tests (JDK 17)
make -C services/flink logs         # follow the TaskManager log
```

Every job parameter is required; the scripts pass `--env local` and the
compose ClickHouse settings, and the JobManager reads `CLICKHOUSE_PASSWORD`
(empty in compose) from its environment.

The job shows as **RUNNING** in the Flink Web UI (http://localhost:8081). It
writes `logs.analytics_events_v2` (`--ch-table`), the table the console reads,
on the subscription `flink-analytics-clickhouse-local`. Skipped messages show
in the job's `analytics.*` metrics and as `event=flink.analytics.*` warn lines
in the TaskManager log. Switching engines:
[architecture.md](architecture.md#stream-engine-handover).

### The lake

The shortest way in is `make data-tour`: it starts the lake, Airflow and Superset,
puts sixty made-up days into it and follows one visitor from a click to a chart,
saying at each stop where to look. What each part is for:
[tech-decisions.md](tech-decisions.md#data-platform-the-lake).

Step by step: `make up-lakehouse` starts it beside core; the one-shot containers make the
bucket, the catalog and the tables. Then send tracking events into it:

```bash
JOB=TrackingToLakeJob bash services/flink/submit-job.sh   # behaviour events, from Pulsar
JOB=OutboxToLakeJob bash services/flink/submit-job.sh     # domain events, from the outbox through Debezium
curl -s localhost:8083/connectors/outbox/status           # is Debezium capturing?
docker exec -it tropis_trino trino --catalog lake --schema bronze
```

```sql
SELECT event_name, count(DISTINCT event_id) FROM tracking_events GROUP BY 1;
SELECT committed_at, operation FROM "tracking_events$snapshots";  -- one per checkpoint with rows
SELECT count(*) FROM tracking_events FOR VERSION AS OF <snapshot_id>;  -- the table as it was then
```

Rows appear with the next checkpoint, 10 s apart here and 60 s by default
(`LAKE_CHECKPOINT_MS`). It is the biggest profile ([memory](#compose-profiles)):
stop Trino when nobody asks it anything.

Trino and Superset show people of a tenant only its rows
([deployment.md](deployment.md#data-platform), _Who gets in_). To see it as one: add
`tenant-<id>:ann` to `data/trino/groups.txt` and ask with
`docker exec -it tropis_trino trino --user ann`; in Superset, make a user with the
role `Tenant demo-north`.

`make up-orchestration` adds Airflow: `lake_models` builds the models each
hour; each night `lake_maintain` deletes erased people and what is past its
retention, and `lake_reconcile` after it compares the lake with ClickHouse and
looks for personal data in bronze. By hand,
with the versions of `data/dbt/requirements.txt` installed:

```bash
cd data/dbt && DBT_PROFILES_DIR=. dbt build --exclude tag:reconcile
```

Two more DAGs run by hand with a range of days: `lake_backfill` brings what
ClickHouse has and the lake does not, `lake_rebuild_clickhouse` gives
ClickHouse back what it lost. The proof that an erased person is in no file of
the lake, against the running stack with ClickHouse migrated (it ends the tables'
history):

```bash
docker exec -e S3_URL=http://seaweedfs:8333 -e AWS_REGION=us-east-1 \
  -e AWS_ACCESS_KEY_ID=tropis -e AWS_SECRET_ACCESS_KEY=tropis_dev_password \
  tropis_airflow /home/airflow/spark/bin/python /opt/tropis/spark/tests/erasure_test.py
```

### gRPC

Reflection is on in dev, so grpcurl needs no `-proto` flags
(`brew install grpcurl`):

```bash
grpcurl -plaintext localhost:50051 list                        # every public service
grpcurl -plaintext localhost:50051 describe tropis.user.v1.UserService

grpcurl -plaintext localhost:50051 grpc.health.v1.Health/Check

# Login → copy accessToken from the response; without a token the tenant comes from x-tenant-id
grpcurl -plaintext -H 'x-tenant-id: dev' \
  -d '{"email":"admin@example.com","password":"Password123!"}' \
  localhost:50051 tropis.auth.v1.AuthService/Login

# Authenticated call — Bearer token in the authorization metadata
grpcurl -plaintext -H "authorization: Bearer <access_token>" \
  localhost:50051 tropis.user.v1.UserService/GetMe

# Admin tier, with an admin's token
grpcurl -plaintext -H "authorization: Bearer <access_token>" \
  -d '{"page_size":10}' localhost:50071 tropis.user.admin.v1.UserAdminService/ListUsers

# Internal tier
grpcurl -plaintext localhost:50061 list
```

Service names, methods and message shapes are defined in
`proto/<domain>/v1/<domain>.proto` (public tier),
`proto/<domain>/admin/v1/<domain>_admin.proto` (admin tier) and
`proto/<domain>/internal/v1/<domain>_internal.proto` (internal tier). Tier rules and error mapping:
[api-conventions.md](api-conventions.md).

### Realtime

`make realtime-listen` prints everything the server pushes to the seeded
admin, and who is online. How it works:
[architecture.md](architecture.md#transport-strategy); the contract:
`proto/realtime/v1/realtime.proto`.

The event stream is plain HTTP, so curl reads it:

```bash
curl -N localhost:3100/api/realtime/events -H "Authorization: Bearer <jwt>"
# Again from a position: what came after it is sent first
curl -N localhost:3100/api/realtime/events -H "Authorization: Bearer <jwt>" -H "Last-Event-ID: <id>"
```

In code, use the SDK, which reconnects, resumes and refreshes the session:

```ts
import { createEventStream, createPresence } from '@tropis/sdk/realtime';

const { session } = api; // createApi(...)
const stop = createEventStream({ baseUrl, session }).subscribe((e) => {
  if (e.payload.case === 'userCreated') console.log(e.payload.value.name);
});
createPresence({ url: baseUrl, session }).subscribe((online) => {
  // Map of user id → 'active' | 'away'; null while it is not known
});
```

### Authorization policy

The rules are `apps/backend/policy/authz.rego` (package `authz`), their tests
`authz_test.rego` next to it. The backend evaluates them in its own process, as
the WebAssembly module
`apps/backend/src/infrastructure/policy/adapters/opa-wasm/authz.wasm.ts`, so
nothing has to run for it. After editing a rule:

```bash
make policy  # opa check --strict, opa test, then compile the module; needs Docker, not the OPA CLI
```

Commit the module with the rule: CI (`policy` job) rebuilds it and fails when
the two differ. `make dev` restarts on the new module. The OPA version is
pinned in `apps/backend/policy/Dockerfile`.

The input is `{"subject": {"id", "tenant", "roles"}, "action", "resource":
{"type", "owner"?}}` and the entrypoint `authz/decision` answers
`{"allow", "reason"}`. To ask one question without the backend:

```bash
echo '{"subject":{"id":"u1","tenant":"dev","roles":["editor"]},"action":"write","resource":{"type":"analytics"}}' |
  docker run --rm -i -v "$PWD/apps/backend/policy:/policy:ro" openpolicyagent/opa:1.23.3 \
    eval -I -d /policy --format pretty data.authz.decision
```

What each role may do: [architecture.md](architecture.md#role-matrix). Every
refusal is a row in `logs.audit_log_v2` (action `authz.denied`) with its reason.

### Temporal

- **Web UI** (`tools`): http://localhost:8233 — running / completed / failed
  workflows, event history, signals, terminate.
- **Workflow:** `userOnboardingWorkflow` (a durable follow-up timer), defined in
  `apps/backend/src/foundation/onboarding/workflows/onboarding.workflow.ts` with its activities in
  `onboarding.activities.ts`, executed by the worker role (one Temporal worker per registered
  queue, here `user-onboarding`; in-process under `make dev`), started by `OnboardingService`
  in the worker when the user consumer applies `identity.user.created`, and read
  back through `UserAdminService/ListOnboarding` (admin only). The delay is
  `ONBOARDING_FOLLOWUP_DELAY_MS`. In the Web UI an execution's id is
  `t.<tenantId>:onboarding-<userId>`: the adapter prefixes every id with its
  tenant.
- **Demo:** `make wf-demo` (add `CRASH=1` for the crash-recovery variant). The
  script runs the shipped role bundles, `dist/public/main.js` (API on :3100)
  and `dist/worker/main.js` (consumers, relay and the Temporal worker; ops on
  :9466), rebuilding them first when `src/` is newer, and stops both on exit;
  the crash variant kills both mid-timer and starts them again. It refuses to
  start while something else answers on :3100, so stop `make dev` first. It
  waits for `GET /api/health`, the worker's `/readyz` and the Temporal worker
  to start, so the core stack must be healthy (`make up`); logs go to
  `$TMPDIR/tropis-wf-demo/`, and the follow-up emails land in Mailpit
  (http://localhost:8025).

```bash
docker logs tropis_temporal                                          # Temporal server
docker exec -it tropis_temporal_postgres psql -U temporal -d temporal  # Temporal's own Postgres (not the app DB)
```

The worker logs event `workflow.worker-started` (`temporal.task_queue: user-onboarding`)
in the backend's own output.

### BullMQ

The app enqueues jobs itself (for example the welcome notification on user
create; the scheduler role enqueues `outbox-maintenance` sweeps). Queues:
`notification` (declared by `foundation/notification/` with `JobsModule.forFeature`),
`outbox-maintenance` (`infrastructure/outbox/`), `user-maintenance` and
`projection-rebuild` (`foundation/user/`), `metrics-export`
(`features/metrics-export/`) and `dead-letter`
(owned by the jobs capability, `src/infrastructure/jobs/jobs.registry.ts`). Bull Board, mounted only in the
`all` role (`make dev`) outside production, without authentication, and
answering only direct requests from localhost, at
http://localhost:3100/api/queues shows waiting, active, completed and failed
jobs with per-job data and retry controls. While what a job needs is
unreachable (SMTP, a store) it waits, 5 s doubling to 5 min, without spending an
attempt, for up to a day (log `jobs.job-postponed`,
`tropis_jobs_postponed_total`). A `notification` job that exhausts
its attempts is copied to `dead-letter` with `__sourceQueue`, `__sourceJobId`,
`__sourceOpts` and `__failReason`. Retrying it in Bull Board re-runs it inside
the dead-letter queue; replaying it to its source queue is
`make jobs-dlq-replay ID=<dlq job id>` (`make jobs-dlq` lists the entries),
which retries the failed source job with a fresh attempt budget, or
re-enqueues it with its recorded attempts and backoff, then removes the
dead-letter entry. Entries are kept 14 days (`DEAD_LETTER_RETENTION`,
`infrastructure/jobs/jobs.registry.ts`), then removed: replay within that. Raw state lives in Redis under `<KEYSPACE_APP>:<KEYSPACE_ENV>:jobs:<queue>:*`.

### Vault

- **Web UI:** http://localhost:8200, sign in with token `dev-root-token`.
  - **Secrets** → `secret/tropis` is the flat map the backend reads; the
    subpaths `secret/tropis/{db,auth,messaging,storage,smtp}` mirror it grouped
    for browsing. The seeded set is in `infra/vault/init.sh`.
  - **Policies** → `tropis-app`, the app's read-only policy.
  - **Access** → AppRole `tropis-app`, token TTLs and capabilities.
- Wiring the backend to Vault: [Vault](#vault-setup) under local setup tasks.
  Why only the backend talks to Vault: [architecture.md](architecture.md).

```bash
docker exec -it tropis_vault sh
export VAULT_TOKEN=dev-root-token
vault kv get secret/tropis                                   # every secret
vault kv get secret/tropis/auth                              # one group
vault kv patch secret/tropis AUTH_HMAC_KEY=a-new-value-of-at-least-32-characters   # read at the next start, only if the environment does not set it
vault token lookup <app-token>                               # a token's policies and TTL
```

## Environment variables

`make install` copies `apps/backend/.env.example` to `apps/backend/.env` and
`apps/frontend/helm/.env.example` to `apps/frontend/helm/.env`. The example
files hold the full list with inline comments. harbor has no `.env`
file: it runs by itself, and `BACKEND_URL=http://localhost:3100
BACKEND_RPC_URL=http://localhost:50051` in front of its command connects it
(`OTLP_BROWSER_URL=http://localhost:4319` and
`OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318` turn its telemetry on).

The backend validates variables with Joi (`apps/backend/src/config/env/`, composed per role in `env.validation.ts`: a role requires only what it uses)
at startup and exits with every validation error listed; unknown variables are
allowed. Required, without a default: `NODE_ENV` and the private keys
(`JWT_PRIVATE_KEY`, `AUTH_HMAC_KEY`, `API_KEY_SEAL_KEY`, `USER_DATA_KEY`; with
`KEYS_ADAPTER=native` the keys service holds them instead). `.env.example` has dev
values, `make auth-keys` prints a new set. Variables read by the code but outside the schema are marked below.

### Backend (`apps/backend/.env`)

| Variable                                                                                                   | Default / dev value                                                                             | Notes                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT` / `RPC_PUBLIC_PORT` / `RPC_ADMIN_PORT` / `RPC_INTERNAL_PORT`                                        | `3100` / `50051` / `50071` / `50061`                                                            | HTTP+WS / public RPC / admin RPC / internal RPC listeners                                                                                                                                                                                                                                                                             |
| `RPC_MAX_IN_FLIGHT`                                                                                        | `256`                                                                                           | unary RPCs one listener runs at once; the next answers `UNAVAILABLE` (load shedding); keep at or below `MONGODB_MAX_POOL_SIZE`                                                                                                                                                                                                        |
| `RPC_MAX_STREAMS` / `RPC_MAX_STREAMS_PER_ADDRESS` / `RPC_STREAM_MAX_LIFETIME_MS`                           | `1024` / `32` / `900000`                                                                        | RPC streams (health Watch, reflection) open per listener and per client address, and how long one lives ([api-conventions.md](api-conventions.md#rpc-hardening))                                                                                                                                                                      |
| `DELETED_USER_RETENTION_DAYS`                                                                              | unset                                                                                           | days a deleted account keeps its personal data before the daily job anonymizes it; unset: never ([deployment.md](deployment.md#data-retention))                                                                                                                                                                                       |
| `OPS_PORT`                                                                                                 | `9464`                                                                                          | ops listener on every role: `/livez`, `/readyz`, `/metrics`                                                                                                                                                                                                                                                                           |
| `NODE_ENV`                                                                                                 | required; `development` in the example                                                          | `development`, `production` or `test`; `production` hides Swagger and Bull Board (which only the `all` role serves anyway) and turns off gRPC reflection                                                                                                                                                                              |
| `GRPC_REFLECTION`                                                                                          | `false`                                                                                         | forces reflection on in production; not needed in dev                                                                                                                                                                                                                                                                                 |
| `CORS_ORIGIN`                                                                                              | `http://localhost:5173`                                                                         | comma-separated absolute URLs; the first is where OAuth callbacks redirect                                                                                                                                                                                                                                                            |
| `LOG_LEVEL`                                                                                                | `info`                                                                                          | `trace`, `debug`, `info`, `warn`, `error`                                                                                                                                                                                                                                                                                             |
| `LOG_HASH_KEY`                                                                                             | the committed dev key                                                                           | at least 32 characters; key of the email hashes in logs (`hmac:<16 hex>`); production requires its own. `pnpm --filter @tropis/backend log:hash-email <email>` prints the hash to search for, with the key set in front of the command                                                                                                |
| `LOG_FORMAT`                                                                                               | empty                                                                                           | `json` writes JSON lines in development too (production always does); read from the environment before config loads                                                                                                                                                                                                                   |
| `SHUTDOWN_TIMEOUT_MS`                                                                                      | `55000` (worker) / `20000` (other roles)                                                        | hard deadline for a whole graceful shutdown, after which the process exits anyway, so it ends inside the pod's termination grace period; read from the environment                                                                                                                                                                    |
| `BOOT_TIMEOUT_MS`                                                                                          | `150000`                                                                                        | the process exits if boot has not finished by then, because `/livez` answers from the start and would never restart a hung boot; read from the environment                                                                                                                                                                            |
| `JWT_PRIVATE_KEY` / `JWT_PUBLIC_KEYS` / `JWT_EXPIRES_IN`                                                   | required / the private key's / `15m`                                                            | Ed25519 keys, 32 bytes base64url: one signs access tokens, the others verify them                                                                                                                                                                                                                                                     |
| `AUTH_HMAC_KEY` / `AUTH_HMAC_KEY_PREVIOUS`                                                                 | required / empty                                                                                | at least 32 characters; protects refresh tokens and the OAuth state                                                                                                                                                                                                                                                                   |
| `SESSION_MAX_AGE`                                                                                          | `30d`                                                                                           | how long after signing in a session ends, however often it is renewed                                                                                                                                                                                                                                                                 |
| `COOKIE_SECURE`                                                                                            | on unless `NODE_ENV` is `development` or `test`                                                 | `Secure` flag of the `tropis_rt` refresh cookie; set `false` only to serve plain HTTP outside development                                                                                                                                                                                                                             |
| `OAUTH_TENANT_ID`                                                                                          | empty                                                                                           | tenant Google/GitHub sign-ins land in; empty makes OAuth callbacks fail with `TENANT_REQUIRED`. It must be registered and active, and first sign-ins need its `selfSignup` on                                                                                                                                                         |
| `NATIVE_OAUTH_REDIRECTS`                                                                                   | `tropis://auth/callback`                                                                        | comma-separated custom-scheme URLs an OAuth sign-in may return a native shell to (exact match; no http(s), no fragment); empty turns native OAuth off ([api-conventions.md](api-conventions.md#native-sessions))                                                                                                                      |
| `API_KEY_SEAL_KEY` / `API_KEY_SEAL_KEY_PREVIOUS`                                                           | required / empty                                                                                | 32 bytes, base64url; encrypts partner API key secrets in the registry and wraps the per-person keys of points notes. Issue a key with `make api-key-create NAME=<partner>` ([api-conventions.md](api-conventions.md#api-keys))                                                                                                        |
| `USER_DATA_KEY` / `USER_DATA_KEY_PREVIOUS`                                                                 | required / empty                                                                                | 32 bytes, base64url; encrypts the names, emails and ages of users ([how](api-conventions.md#how-the-encryption-works)). Losing it loses them                                                                                                                                                                                          |
| `SERVICE_TOKEN`                                                                                            | the committed dev token                                                                         | the internal RPC tier's single caller (`shared`) while `SERVICE_CALLER_TOKENS` is empty; a role that opens the internal listener refuses to start with neither                                                                                                                                                                        |
| `SERVICE_CALLER_TOKENS`                                                                                    | empty                                                                                           | internal tier callers, one token, tenant list and method list each: `{"<caller>":{"token":"...","tenants":["acme"],"methods":["tropis.user.internal.v1.UserInternalService/*"]}}` (`"*"`: any tenant); development also takes `{"<caller>":"<token>"}`; the access log names the caller                                               |
| `RATE_LIMIT_TTL_MS` / `RATE_LIMIT_DEFAULT` / `RATE_LIMIT_AUTH` / `RATE_LIMIT_REFRESH`                      | `60000` / `100` (`.env.example`: `1000`) / `10` / `60`                                          | per-client-address limits, counted in Redis across replicas; `RATE_LIMIT_AUTH` covers login, the OAuth code exchange and OAuth callbacks; refresh has its own `RATE_LIMIT_REFRESH`, because it runs on every page load. The public and admin RPC listeners apply the same limits (`auth` on `Login`), per client address and per user |
| `RATE_LIMIT_TENANT` / `RATE_LIMIT_API_KEY`                                                                 | `6000` / `600`                                                                                  | what one tenant's signed-in and signed calls may add up to per `RATE_LIMIT_TTL_MS`, over HTTP and RPC together; signed calls per minute of an API key issued without a quota of its own                                                                                                                                               |
| `SIGNUP_RATE_LIMIT_IP` / `SIGNUP_RATE_LIMIT_TENANT` / `SIGNUP_RATE_LIMIT_WINDOW_S`                         | `10` / `200` / `3600`                                                                           | self sign-ups per client address (across tenants) and per tenant per window; over the limit → `RATE_LIMITED`; fail open when Redis is down                                                                                                                                                                                            |
| `HUMAN_CHECK_ADAPTER` / `TURNSTILE_SECRET_KEY`                                                             | `disabled` / empty                                                                              | `turnstile` makes self sign-up ask for a solved Cloudflare Turnstile challenge; needs the secret here and `VITE_TURNSTILE_SITE_KEY` in helm. To try it without an account: Cloudflare's test keys, `1x0000000000000000000000000000000AA` and `1x00000000000000000000AA`                                                               |
| `MIN_CLIENT_VERSIONS`                                                                                      | empty                                                                                           | the oldest version of our apps served, per platform: `ios@1.4.0,android@1.4.0`; an older one gets `426 CLIENT_TOO_OLD` ([api-conventions.md](api-conventions.md#old-clients))                                                                                                                                                         |
| `FLAGS_ADAPTER` / `FLAGS_FILE`                                                                             | `defaults` / empty                                                                              | feature flags: `flagd` reads them from the file and follows its changes; to try it, `FLAGS_FILE=../../infra/k8s/base/backend/flags.json`                                                                                                                                                                                              |
| `E2E_RATE_LIMIT_AUTH` / `E2E_RATE_LIMIT` / `E2E_SIGNUP_RATE_LIMIT` _(Makefile variables)_                  | `200` / `1000` / `1000`                                                                         | `make test-e2e` starts the backend with `RATE_LIMIT_AUTH`, `RATE_LIMIT_REFRESH` + `RATE_LIMIT_DEFAULT`, and both sign-up limits set to them (the CI job uses the same values), because the suite makes many real sign-ins, page loads and sign-ups from one address                                                                   |
| `KEYSPACE_APP` / `KEYSPACE_ENV`                                                                            | `tropis` / `NODE_ENV`                                                                           | `{app}:{env}` prefix of every cache, kv, lock, ratelimit and dedup key                                                                                                                                                                                                                                                                |
| `CACHE_ADAPTER` / `LOCK_ADAPTER` / `RATE_LIMIT_ADAPTER` / `DEDUP_ADAPTER`                                  | `redis`                                                                                         | `redis` or `disabled`                                                                                                                                                                                                                                                                                                                 |
| `KV_ADAPTER`                                                                                               | `redis`                                                                                         | `redis`, `aerospike` or `disabled`                                                                                                                                                                                                                                                                                                    |
| `VECTOR_ADAPTER` / `SEARCH_ADAPTER` / `OLAP_ADAPTER` / `OBJECTS_ADAPTER` / `WORKFLOW_ADAPTER`              | `pgvector` / `elasticsearch` / `clickhouse` / `s3` / `temporal`                                 | that adapter or `disabled`                                                                                                                                                                                                                                                                                                            |
| `WAREHOUSE_ADAPTER` / `TRINO_URL`                                                                          | `disabled` / `http://localhost:8090`                                                            | `trino` or `disabled`: where the worker reads metrics exports from; `trino` needs the `lakehouse` profile, and `OBJECTS_ADAPTER=s3` for the files                                                                                                                                                                                     |
| `GRAPH_ADAPTER`                                                                                            | `disabled`                                                                                      | `neo4j` or `disabled`; `neo4j` needs the `graph` profile                                                                                                                                                                                                                                                                              |
| `REALTIME_ADAPTER`                                                                                         | `redis`                                                                                         | `redis` (pushes reach clients of every process) or `local` (only the publishing process)                                                                                                                                                                                                                                              |
| `REALTIME_MAX_CONNECTIONS` / `REALTIME_MAX_CONNECTIONS_PER_USER`                                           | `10000` / `20`                                                                                  | open event streams and sockets a realtime process holds, in all and per user; past them it answers `SERVICE_UNAVAILABLE` / `RATE_LIMITED`                                                                                                                                                                                             |
| `SECRETS_ADAPTER`                                                                                          | `vault` (schema default `env`)                                                                  | `vault` or `env`; `vault` fills unset keys from Vault KV in development only (production: ESO)                                                                                                                                                                                                                                        |
| `MAIL_ADAPTER`                                                                                             | `smtp`                                                                                          | `smtp` or `log` (messages are logged, not sent)                                                                                                                                                                                                                                                                                       |
| `KEYS_ADAPTER` / `KEYS_SERVICE_URL` / `KEYS_SERVICE_TOKEN` / `KEYS_ADMIN_TOKEN` / `KEYS_DATA_TOKEN`        | `local` / `http://localhost:50052` / the committed dev tokens                                   | `native` moves the private keys to `services/rust/keys` (`https://` in production, with `MTLS_DIR`): the backend then needs `JWT_PUBLIC_KEYS` and the tokens, not the keys                                                                                                                                                            |
| `STREAM_ENGINE`                                                                                            | `node`                                                                                          | the one writer of analytics events to OLAP: `node` (`AnalyticsProcessor`) or `flink` (`services/flink`) — see [Flink](#flink)                                                                                                                                                                                                         |
| `MESSAGING_ADAPTER`                                                                                        | `pulsar`                                                                                        | adapter behind `MessagingPort`: `pulsar`, `kafka` or `disabled`; the Pulsar connection is opened only with `pulsar`                                                                                                                                                                                                                   |
| `MESSAGING_MAX_REDELIVERIES` / `MESSAGING_REDELIVERY_DELAY_MS` / `MESSAGING_MAX_REDELIVERY_DELAY_MS`       | `10` / `1000` / `30000`                                                                         | redelivery of a failed message: the delay doubles from the base up to the ceiling (at most `50000`), then the message is dead-lettered                                                                                                                                                                                                |
| `MESSAGING_CONSUMER_CONCURRENCY`                                                                           | `16`                                                                                            | messages one subscription settles at once, one at a time per ordering key (`key_shared`: the message key; `exclusive`/`failover`: the whole stream); Kafka settles that many partitions at once. A consumer handles about concurrency ÷ handler latency messages per second per pod                                                   |
| `PULSAR_SERVICE_URL`                                                                                       | `pulsar://localhost:6650`                                                                       |                                                                                                                                                                                                                                                                                                                                       |
| `PULSAR_TOKEN`                                                                                             | empty                                                                                           | the local broker asks for none; required in production ([deployment.md](deployment.md#pulsar-access))                                                                                                                                                                                                                                 |
| `PULSAR_NAMESPACE`                                                                                         | `public/default` in development and test; required elsewhere                                    | `<tenant>/<namespace>` of this environment's topics, one per environment                                                                                                                                                                                                                                                              |
| `KAFKA_BROKERS` / `KAFKA_CLIENT_ID`                                                                        | `localhost:9092` / `tropis-backend`                                                             | used when `MESSAGING_ADAPTER=kafka`                                                                                                                                                                                                                                                                                                   |
| `OUTBOX_RETENTION_DAYS`                                                                                    | `7`                                                                                             | days a dispatched or skipped outbox row is kept before its TTL deletes it                                                                                                                                                                                                                                                             |
| `MONGODB_URI`                                                                                              | `mongodb://localhost:27018/tropis?directConnection=true` in the example                         | keep the line: the schema default `mongodb://localhost:27017/tropis` does not reach the local container; see the MongoDB note below                                                                                                                                                                                                   |
| `MONGODB_MAX_POOL_SIZE` / `MONGODB_WAIT_QUEUE_TIMEOUT_MS`                                                  | `256` / `1000`                                                                                  | connection pool and how long a query waits for a connection before it fails                                                                                                                                                                                                                                                           |
| `MTLS_DIR`                                                                                                 | empty                                                                                           | a directory with `tls.crt`, `tls.key` and `ca.crt`: stores with TLS on are shown this certificate, and the internal RPC port asks callers for theirs ([deployment.md](deployment.md#mutual-tls))                                                                                                                                      |
| `REDIS_HOST` / `REDIS_PORT` / `REDIS_PASSWORD`                                                             | `localhost` / `6379` / empty                                                                    |                                                                                                                                                                                                                                                                                                                                       |
| `REDIS_USERNAME` / `REDIS_TLS` / `REDIS_TLS_CA`                                                            | empty / `false` / empty                                                                         | ACL user; TLS with a verified certificate                                                                                                                                                                                                                                                                                             |
| `REDIS_STATE_*` / `REDIS_CACHE_*`                                                                          | the `REDIS_*` values                                                                            | `_HOST`, `_PORT`, `_USERNAME`, `_PASSWORD`, `_TLS` of one of the two connections: state (sessions, locks, jobs), which must not evict, and cache, which may ([deployment.md](deployment.md#redis))                                                                                                                                    |
| `CLICKHOUSE_HOST` / `CLICKHOUSE_USER` / `CLICKHOUSE_PASSWORD` / `CLICKHOUSE_DATABASE`                      | `http://localhost:8123` / `default` (`tropis_app` in the example) / empty / `logs`              |                                                                                                                                                                                                                                                                                                                                       |
| `CLICKHOUSE_MAX_OPEN_CONNECTIONS`                                                                          | `40`                                                                                            | sockets of the ClickHouse client; every analytics and tracking message holds one insert until the async-insert flush, so keep it above both subscriptions' `MESSAGING_CONSUMER_CONCURRENCY` plus the dashboard reads                                                                                                                  |
| `NEO4J_URI` / `NEO4J_USER` / `NEO4J_PASSWORD`                                                              | `bolt://localhost:7687` / `neo4j` / `tropis_dev_password` in the example                        | used when `GRAPH_ADAPTER=neo4j`                                                                                                                                                                                                                                                                                                       |
| `AEROSPIKE_HOSTS`                                                                                          | `localhost:3000`                                                                                | comma-separated `host:port` list, read by `aerospike-connection.module.ts` when `KV_ADAPTER=aerospike`                                                                                                                                                                                                                                |
| `POSTGRES_HOST` / `POSTGRES_PORT` / `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` / `POSTGRES_SSL` | `localhost` / `5432` / `tropis` / `tropis_dev_password` / `tropis` / `false`                    | Vault dynamic credentials replace user/password when available                                                                                                                                                                                                                                                                        |
| `POSTGRES_SSL_CA`                                                                                          | empty                                                                                           | PEM of the CA behind the server certificate (with `POSTGRES_SSL=true`); TLS always verifies the certificate, against the system roots when unset                                                                                                                                                                                      |
| `DATABASE_URL` _(outside schema)_                                                                          | `postgres://tropis:tropis_dev_password@localhost:5432/tropis` in the example                    | read only by `migrate:pg`, not by the backend                                                                                                                                                                                                                                                                                         |
| `POSTGRES_CREDENTIALS`                                                                                     | `static`                                                                                        | `static` uses `POSTGRES_USER` / `POSTGRES_PASSWORD`; `vault` leases them from the Vault database engine (role `tropis-app`), fails boot when it cannot, renews them after a third of the lease and retires pool connections by then. Never falls back from one to the other                                                           |
| `POSTGRES_POOL_MAX` / `POSTGRES_CONNECTION_TIMEOUT_MS`                                                     | `20` / `1000`                                                                                   | pool size, and how long a query waits for a pooled connection before it fails                                                                                                                                                                                                                                                         |
| `POSTGRES_STATEMENT_TIMEOUT_MS` / `POSTGRES_IDLE_IN_TRANSACTION_TIMEOUT_MS`                                | `10000` / `10000`                                                                               | server-side `statement_timeout` and `idle_in_transaction_session_timeout` of every pool connection                                                                                                                                                                                                                                    |
| `ELASTICSEARCH_NODE` / `ELASTICSEARCH_USERNAME` / `ELASTICSEARCH_PASSWORD`                                 | `http://localhost:9200` / empty / empty                                                         |                                                                                                                                                                                                                                                                                                                                       |
| `S3_ENDPOINT` / `S3_PORT` / `S3_USE_SSL` / `S3_ACCESS_KEY` / `S3_SECRET_KEY` / `S3_REGION` / `S3_BUCKET`   | `localhost` / `9900` / `false` / `tropis` / `tropis_dev_password` / `us-east-1` / `app-uploads` |                                                                                                                                                                                                                                                                                                                                       |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_FROM` / `SMTP_USER` / `SMTP_PASS`                                        | `localhost` / `1025` / `noreply@tropis.local` / empty / empty                                   | Mailpit in dev                                                                                                                                                                                                                                                                                                                        |
| `OTEL_SERVICE_NAME` / `OTEL_EXPORTER_OTLP_ENDPOINT`                                                        | `tropis-backend` / `http://localhost:4318`                                                      | traces go to the OTel Collector (`observability` profile). The endpoint is a base URL (the exporter appends `/v1/traces`; validation rejects one that already ends in it); `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` takes a full URL, and `OTEL_TRACES_SAMPLER` / `OTEL_TRACES_SAMPLER_ARG` set sampling (default: every trace)           |
| `SERVICE_VERSION` / `SERVICE_ROLE`                                                                         | package version / set by the entry                                                              | `service.version` / `service.role` on every span and log record; the role is set by the entry point (`src/roles/<role>/role.ts`: `all`, `public`, `admin`, `internal`, `realtime`, `worker` or `scheduler`), not by configuration                                                                                                     |
| `WORKER_PROFILE`                                                                                           | `all`                                                                                           | the part of the worker role this process runs: `relay`, `events`, `jobs`, `workflows` or all of them ([architecture.md](architecture.md#worker-profiles))                                                                                                                                                                             |
| `TEMPORAL_ADDRESS` / `TEMPORAL_NAMESPACE`                                                                  | `localhost:7233` / `default`                                                                    | each workflow queue is declared by its module (`user-onboarding`)                                                                                                                                                                                                                                                                     |
| `TEMPORAL_TLS` / `TEMPORAL_TLS_CA` / `TEMPORAL_API_KEY`                                                    | `false` / empty / empty                                                                         | TLS with a verified certificate; the key needs it                                                                                                                                                                                                                                                                                     |
| `ONBOARDING_FOLLOWUP_DELAY_MS`                                                                             | `30000`                                                                                         | onboarding workflow's follow-up timer                                                                                                                                                                                                                                                                                                 |
| `VAULT_ADDR` / `VAULT_TOKEN` / `VAULT_SECRET_PATH`                                                         | `http://localhost:8200` / empty / `secret/data/tropis`                                          | see [Vault setup](#vault-setup)                                                                                                                                                                                                                                                                                                       |
| `VAULT_ROLE_ID` / `VAULT_SECRET_ID`                                                                        | empty                                                                                           | AppRole login; takes precedence over `VAULT_TOKEN`                                                                                                                                                                                                                                                                                    |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_CALLBACK_URL`                                        | empty / empty / `http://localhost:3100/api/auth/google/callback`                                | see [OAuth](#oauth)                                                                                                                                                                                                                                                                                                                   |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` / `GITHUB_CALLBACK_URL`                                        | empty / empty / `http://localhost:3100/api/auth/github/callback`                                | see [OAuth](#oauth)                                                                                                                                                                                                                                                                                                                   |

**MongoDB:** the container runs a single-node replica set `rs0`, which the
outbox needs for transactions. From the host keep `directConnection=true` on
port 27018: the member advertises `mongodb:27017`, a Docker-network name that
does not resolve on the host, so topology discovery would fail.

**Multi-tenancy:** there is no fallback tenant. Everything takes the tenant
from the token or `X-Tenant-ID` ([Adding a tenant](#adding-a-tenant)); OAuth
sign-ins use `OAUTH_TENANT_ID`.

**Adding a variable:** add it to `apps/backend/.env.example`, and to the Joi
schema when it needs validation or a default.

### helm (`apps/frontend/helm/.env`)

| Variable                   | Dev value                | Notes                                                                                                                            |
| -------------------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_RPC_URL`             | `http://localhost:50051` | backend public RPC listener (Connect protocol)                                                                                   |
| `VITE_ADMIN_RPC_URL`       | `http://localhost:50071` | backend admin RPC listener (Connect protocol)                                                                                    |
| `VITE_WS_URL`              | `http://localhost:3100`  | Presence socket (Socket.IO); the event stream uses `VITE_API_BASE_URL`                                                           |
| `VITE_OTLP_URL`            | unset                    | Browser telemetry endpoint; unset turns it off                                                                                   |
| `VITE_TRACES_SAMPLE_RATIO` | `1`                      | Share of traces the browser keeps; use the backend's                                                                             |
| `VITE_TURNSTILE_SITE_KEY`  | empty                    | Turnstile site key; shows the human check on the sign-up form                                                                    |
| `VITE_OAUTH_PROVIDERS`     | empty                    | `google`, `github` or `google,github`: which sign-in buttons to show                                                             |
| `VITE_TOOL_URLS`           | unset                    | `name=URL,…`: where the System page opens each tool; unset, `vite dev` uses the ports of this machine and a build shows no links |
| `VITE_RELEASE`             | `dev`                    | `service.version` of the console's telemetry                                                                                     |
| `VITE_STORE_URL`           | empty                    | mobile builds: the app's store page, opened by the update screen                                                                 |
| `VITE_API_BASE_URL`        | `http://localhost:3100`  | bare origin **without** `/api` — the SDK appends it                                                                              |
| `VITE_SITE_URL`            | `http://localhost:5173`  | public origin for absolute canonical / Open Graph URLs                                                                           |
| `VITE_TENANT_ID`           | `dev`                    | tenant the console signs in to (sent as `X-Tenant-ID`)                                                                           |

## Local setup tasks

### Vault setup

`vault` (dev mode: in-memory, unsealed, root token `dev-root-token`) and the
one-shot `vault-init` are the `secrets` profile, which `make up` includes. `vault-init` runs
`infra/vault/init.sh`: it writes the KV secrets, the `tropis-app` policy, an
AppRole and dynamic PostgreSQL credentials
(`database/creds/tropis-app`), then prints the values to paste:

```bash
docker logs tropis_vault_init
```

Pick one option and put it in `apps/backend/.env`:

```env
# Option A — static token
VAULT_ADDR=http://localhost:8200
VAULT_TOKEN=dev-root-token
VAULT_SECRET_PATH=secret/data/tropis

# Option B — AppRole (values from the vault-init log)
VAULT_ADDR=http://localhost:8200
VAULT_ROLE_ID=<role_id>
VAULT_SECRET_ID=<secret_id>
VAULT_SECRET_PATH=secret/data/tropis
```

The seeded secrets use Docker-network hostnames (`mongodb`, `redis`, …), which
only resolve inside compose, so keep the `localhost` values in `.env`: Vault
fills only keys that are not already set. How the backend loads and merges
Vault secrets: [architecture.md](architecture.md#secrets-vault).

### OAuth

Google and GitHub sign-in stay disabled until both the client ID and secret are
set; an unconfigured provider answers `501` with code `OAUTH_NOT_CONFIGURED`.

**Google:** Google Cloud Console → APIs & Services → Credentials → Create OAuth
2.0 Client ID (Web application) → authorised redirect URI
`http://localhost:3100/api/auth/google/callback`.

**GitHub:** Settings → Developer settings → OAuth Apps → New OAuth App →
callback URL `http://localhost:3100/api/auth/github/callback`.

```env
GOOGLE_CLIENT_ID=your-google-client-id
GOOGLE_CLIENT_SECRET=your-google-client-secret
GOOGLE_CALLBACK_URL=http://localhost:3100/api/auth/google/callback

GITHUB_CLIENT_ID=your-github-client-id
GITHUB_CLIENT_SECRET=your-github-client-secret
GITHUB_CALLBACK_URL=http://localhost:3100/api/auth/github/callback
```

Name the same providers in the console's `VITE_OAUTH_PROVIDERS`: it shows no
button for a provider that is not in the list.

Set `OAUTH_TENANT_ID` to a registered, active tenant; a first sign-in creates
an account there only when the tenant has `selfSignup` on
([Adding a tenant](#adding-a-tenant)). After a successful sign-in the backend
redirects to `<first CORS_ORIGIN>/auth/callback#code=<one-time code>`; helm's
`/auth/callback` route trades the code (valid 60 s, once) for a token pair
through `POST /api/auth/oauth/exchange` (`completeOAuthSignIn` in
`@tropis/sdk`). The sign-in flow and account linking:
[architecture.md](architecture.md#oauth2--sso).

### Adding a tenant

There is no default tenant. A tenant exists once it is
registered in the tenant directory (the MongoDB `tenants` collection): sign-up,
login and every token of an unregistered or suspended tenant are refused
([architecture.md](architecture.md#tenant-directory)). `make seed` registers
`dev` with self sign-up on, and the backend e2e suite registers `e2e`.
Tenants are registered and changed by an `operator`, through
`TenantAdminService`; the command below calls it as `operator@example.com`
(`make seed` creates it; [other accounts and environments](#dead-work)):

```bash
make tenant-create ID=tenant-a NAME='Tenant A' SELF_SIGNUP=true   # register, or update an existing one
make tenant-create ID=tenant-a NAME='Tenant A' STATUS=suspended   # suspend it: refused from the next request, open streams end
make tenant-create ID=tenant-a NAME='Tenant A' BOOTSTRAP=true  # the first tenant, before any operator exists: written to MongoDB (MONGODB_URI)
```

`REGION=eu-west-1` records where the tenant's data belongs, for operators only:
nothing is stored or routed by it. Left out, the tenant keeps the one it has.
`SELF_SIGNUP` defaults to `false`: only an admin of the tenant can then add
users. Calls without a token name their tenant with `X-Tenant-ID`, so sign-up
and login land in the tenant the header names:

```bash
grpcurl -plaintext -H 'x-tenant-id: tenant-a' \
  -d '{"name":"Admin","email":"admin@tenant-a.test","password":"Password123!"}' \
  localhost:50051 tropis.user.v1.UserService/SignUp

make promote-admin EMAIL=admin@tenant-a.test TENANT_ID=tenant-a   # optional: make it the tenant's admin

curl -s -X POST http://localhost:3100/api/auth/login \
  -H 'Content-Type: application/json' -H 'X-Tenant-ID: tenant-a' \
  -d '{"email":"admin@tenant-a.test","password":"Password123!"}'
```

Emails are unique per tenant, not globally. The issued JWT carries
`tenantId`; afterwards a header naming another tenant is rejected
(`TENANT_MISMATCH`). helm signs in to `VITE_TENANT_ID` (`dev` when unset); the
seeder, `promote-admin`, `promote-operator` and the dev tools use `TENANT_ID` (`dev` when unset),
so by default they all meet in one tenant. OAuth sign-ins land in
`OAUTH_TENANT_ID`.

### Migrations

One command brings MongoDB, PostgreSQL, ClickHouse and, when on, Neo4j to the current schema.
It applies what each store has not had yet, in order, and is safe to run again:

```bash
make migrate                # apply what is pending
make migrate STATUS=1       # list it, change nothing
```

A migration lives beside the code that owns the table, so removing a feature
removes them too. The runner (`src/infrastructure/migrations/`) collects them:

| Store      | Folder                           | Written as                                       | Recorded in                     |
| ---------- | -------------------------------- | ------------------------------------------------ | ------------------------------- |
| MongoDB    | `<owner>/migrations/mongo/`      | TypeScript: `export default { description, up }` | `schema_migrations`             |
| PostgreSQL | `<owner>/migrations/postgres/`   | JavaScript for node-pg-migrate                   | `pgmigrations`                  |
| ClickHouse | `<owner>/migrations/clickhouse/` | SQL, each statement ended by `;`                 | `logs.schema_migrations`        |
| Neo4j      | `<owner>/migrations/neo4j/`      | Cypher, each statement ended by `;`              | `(:SchemaMigration {id})` nodes |

To write one, name it `<UTC time>-<what-it-does>` (`20261224093000-add-plan.ts`):
the name orders it among all owners. It must be safe to run again, since a crash
can come before the record, and must leave what the running release reads
([expand and contract](deployment.md#2-database-forward-compatible-migrations-only)). For PostgreSQL,
`pnpm --filter @tropis/backend migrate:pg create <name>` writes the file and
`migrate:pg down` rolls the last one back.

A ClickHouse file can open with directives:

| Line                        | Meaning                                                               |
| --------------------------- | --------------------------------------------------------------------- |
| `-- only-if-table: <table>` | Only installs that have this old table need it; others just record it |
| `-- by-hand: <why>`         | A deploy leaves it alone; an operator names it: `migrate up <name>`   |

What each store checks at startup:

- **MongoDB**: every index is declared once, with the query it serves, in the
  owning module. Development and test build them at boot (`autoIndex`), other
  environments only by migration. A repository that depends on a unique index
  asserts it (`assertIndexes`), so without the migrations the backend does not
  start. A migration that finds data it cannot index names the rows and stops.
- **PostgreSQL**: `infra/postgres/init.sql` runs once on an empty volume, as the
  superuser, and provides only what a migration account may lack the privilege
  for: the `vector` extension and the `tropis_tenant_scope` role. The pgvector
  adapter then checks the table, its row-level security and the pgvector
  version (0.8 or newer); until they match, `vector` is `down` and names what is
  missing. It turns `up` without a restart.
- **ClickHouse**: the event tables deduplicate by `event_id`, so query them with
  `FINAL` ([architecture.md](architecture.md#clickhouse-deduplication)), and
  `0006-tenant-row-policies` fences every tenant table
  ([architecture.md](architecture.md#multi-tenancy)).

## Troubleshooting

### A container did not start

It probably belongs to a profile. `make up` starts core and the profiles the
backend needs, not the others; see
[Compose profiles](#compose-profiles) for which profile owns what, or run
`docker compose -f infra/docker/docker-compose.yml --profile <name> config --services`.

### Health check returns 503

The probed dependencies and what each one's outage does:
[tech-decisions.md](tech-decisions.md#degradation-behavior). Both `/api/health` and `/readyz` on the ops port
answer 503 when a dependency the role requires is down (`READINESS_PROBES`;
under `make dev`: `documents`, `kv`, `lock`, `dedup`, `policy`, `messaging`, `consumers`, `jobs`).
`/api/health` names none of them; `/readyz` does, and lists the optional
probes that cost no network round trip (`consumers`, where it is not
required) in `degraded`. It answers 503 `{"status":"starting"}` until boot has
finished. The console's System page shows every probe. Then read the
failing container's logs.

Common causes: Elasticsearch or Pulsar still warming up, the stack started with `make up-core`, the MongoDB replica set not
ready, or a Docker service name in `.env` (from the host use `localhost`;
service names resolve only inside the compose network).

### Containers exit or keep restarting

Elasticsearch, Pulsar, ClickHouse and Flink are memory-hungry. Symptoms: exit
code 137 (OOM-killed), Elasticsearch stuck initialising, a Pulsar restart loop.

- Give Docker Desktop at least 8 GB; what each profile takes:
  [Compose profiles](#compose-profiles).
- Start only what you need: `make up` instead of `make up-all`.
- Elasticsearch on Linux may need `sudo sysctl -w vm.max_map_count=262144`.
- Find the culprit: `docker compose -f infra/docker/docker-compose.yml ps`, then
  `docker compose -f infra/docker/docker-compose.yml logs <service>`.

### Pulsar fails topics with `Error while recovering ledger`

Local Pulsar runs standalone in ZooKeeper metadata mode
(`PULSAR_STANDALONE_USE_ZOOKEEPER=1`), because that mode gives the bookie a
fixed identity (`127.0.0.1:3181`); the default RocksDB mode picks a random
bookie port on every start, so a recreated container can no longer read the
ledgers its volume holds. The service gets 60 s to stop cleanly
(`stop_grace_period`).

After a hard stop (`docker kill`, a Docker Desktop crash) the bookie's old
registration outlives the restart and it fails to register once; restart it
again and the data is readable:

```bash
docker restart tropis_pulsar
```

A volume whose ledgers still fail after that restart (for example one written
in RocksDB mode) cannot be recovered. Local Pulsar holds only replayable dev
traffic, so replace the volume:

```bash
docker compose -f infra/docker/docker-compose.yml rm -sf pulsar
docker volume rm tropis_pulsar_data
make up
```

### MongoDB replica set not initialised

Symptom: `Transaction numbers are only allowed on a replica set member`. The
container's health check sets the replica set up (`infra/docker/mongo-rs.js`), so
the container is healthy only with a primary that takes writes. See why it is not:

```bash
docker inspect --format '{{json .State.Health}}' tropis_mongodb           # the last checks and what they said
docker exec tropis_mongodb mongosh --quiet --file /mongo-rs.js            # run it by hand (safe to repeat)
```

If the volume is in a bad state, run
`docker compose -f infra/docker/docker-compose.yml --profile '*' down -v`
(wipes all data) and start again. Without `--profile '*'` the volumes of
profiled containers stay in use and cannot be removed. Keep `MONGODB_URI` on host port 27018 with
`directConnection=true`, as in `.env.example`.

### A container cannot reach MongoDB, or mongo-express crash-loops

The member must advertise `mongodb:27017`, the compose service name. A set
advertising `localhost` is unusable by clients that perform topology discovery —
they resolve the member to their own loopback and get
`ECONNREFUSED ::1:27017`. mongo-express is such a client, because it drops
query options and cannot be told `directConnection=true`.

The health check (`infra/docker/mongo-rs.js`) sets this name, also on an older
volume. See what the set advertises:

```bash
docker exec tropis_mongodb mongosh --quiet --eval 'rs.conf().members[0].host'
```

Host clients are a separate case: `mongodb` does not resolve outside Docker, so
`MONGODB_URI` keeps `directConnection=true` against port 27018.

### Redis keys missing: a local Redis shadows the container

Symptom: the backend works (auth, dedup, caching behave), but
`docker exec tropis_redis redis-cli ...` shows an empty Redis and keys such as
`tropis:development:t.<tenant>:cache:user:profile:v1:<id>` are nowhere.

Cause: a local (Homebrew) Redis on `127.0.0.1:6379` shadows `tropis_redis` for
host processes such as `make dev`. macOS resolves `localhost` to `127.0.0.1`
first, so the host backend talks to the local Redis while `docker exec` queries
the empty container.

```bash
lsof -iTCP:6379 -sTCP:LISTEN -n -P        # shows both a local redis-server and com.docker
redis-cli -h 127.0.0.1 -p 6379 dbsize     # where the host backend's keys actually are
brew services stop redis                  # make tropis_redis authoritative, then restart make dev
```

### RPC CORS errors

Symptom: browser console `CORS policy` errors on calls to `localhost:50051` or `localhost:50071`.

- The public and admin RPC listeners echo back only the origins in the backend's
  `CORS_ORIGIN` (plus the fixed native-shell origins), the same list REST uses.
  Add your frontend origin to `CORS_ORIGIN` in `apps/backend/.env` and restart
  the backend.
- OPTIONS preflight fails but the origin is listed: the request sends a header
  beyond the Connect protocol headers and `Authorization`, `X-Request-Id`,
  `X-Tenant-Id`, `X-Human-Check`, `X-Tropis-Client-Version`, `Traceparent` and
  `Tracestate`, which is all
  `transport/rpc/rpc-cors.ts` allows.
- Check the listener is up with `nc -z localhost 50051` (admin: `50071`).

### Port conflicts

Aerospike holds host ports 3000, 3001 and 3003, which is why the backend runs
on 3100, Grafana on 3101 and Superset on 3200. Other easily-hit ports: Pulsar
6650 and its admin port 8080, ClickHouse 8123 and 9000, Flink 8081, Temporal UI 8233.

```bash
lsof -i :3100
```

Stop the other process, or change the host side of the mapping in
`infra/docker/docker-compose.yml` (and the matching value in `.env`). The backend
does not use ClickHouse's 9000, so that one needs no other change.

Pulsar's 6650 needs more than another host port: the broker tells each client
which address to connect to, with the port it listens on itself. Set
`brokerServicePort` in the `standalone.conf` of the container (`/pulsar/conf`) to
the new port too, publish that port, and put it in `PULSAR_SERVICE_URL` (and in
`services/flink/submit-job.sh` when you run Flink).

### The backend refuses to start after an update

`make install` creates a missing `.env` but never changes one you have, so a new
required variable is missing from it. List the names that differ and copy what
you lack (lines with `<`) from the example; helm's two files compare the same way:

```bash
diff <(grep -oE '^[A-Z0-9_]+' apps/backend/.env.example | sort) <(grep -oE '^[A-Z0-9_]+' apps/backend/.env | sort)
```

### harbor dev server returns 500 with `ENOENT .next/routes-manifest.json`

`next dev` and `next build` share `apps/frontend/harbor/.next`, so a build while
the dev server runs pulls the manifest out from under it. The usual trigger is
`pnpm -r build` / `make build` in another terminal. Symptoms, in order: missing
stylesheets (`GET /_next/static/css/app/layout.css` → 404, unstyled page), then
500 on every route.

Fix: stop the dev server, `rm -rf apps/frontend/harbor/.next`, start it again.
To check harbor's rendered output while builds run, use the production server,
which does not race with `next dev`:

```bash
pnpm --filter @tropis/harbor build && pnpm --filter @tropis/harbor start   # http://localhost:4000
```

### pnpm workspace issues

- `Cannot find module '@tropis/shared'` (or `@tropis/contracts-*`) →
  `pnpm -w build:packages`, then `pnpm install` to relink.
- Nested or phantom `node_modules` → run `pnpm install` from the repo root only;
  never `npm install` inside a package.
- A native dependency fails to build → build scripts are allow-listed in
  `pnpm.onlyBuiltDependencies` in the root `package.json`; check it is listed.
- Lockfile mismatch in CI → reproduce with `pnpm install --frozen-lockfile`, then
  run `pnpm install` and commit the updated `pnpm-lock.yaml`.

### Vault errors

- Secrets, policy or AppRole missing → dev mode keeps everything in memory, so
  restarting `vault` empties it. Re-seed with
  `docker compose -f infra/docker/docker-compose.yml restart vault vault-init`,
  and copy the new AppRole `secret_id` from `docker logs tropis_vault_init` if
  you use Option B.
- `permission denied` → the token or AppRole in `apps/backend/.env` does not
  match the running Vault, or lacks a path in the `tropis-app` policy written by
  `infra/vault/init.sh`.
- `connection refused` → `docker compose -f infra/docker/docker-compose.yml logs vault`,
  and check port 8200 is published.
- Dynamic DB credentials warn in the vault-init log → PostgreSQL is not ready yet;
  re-run `vault-init` once `postgres` is up.
