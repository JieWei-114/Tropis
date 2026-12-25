# Technology Decisions

Which technology does which job in this foundation, when to use it, when not
to, and what happens when it is down. Every datastore, broker and tool here
exists for one distinct role.

Golden rule: **pick the tool by access pattern, not by familiarity.** When two
tools could work, the decision tables below settle it.

Backend paths are relative to `apps/backend/src/` unless they start with
`apps/`, `infra/`, `packages/`, `services/` or `proto/`. Compose
services live in `infra/docker/docker-compose.yml`; a service with no profile
starts with the core stack. How to start each profile and open the admin UIs:
[development.md](development.md). System-level data flow:
[architecture.md](architecture.md).

---

## Responsibility map

Every external system sits behind a capability port in
`infrastructure/<capability>/` (`<capability>.port.ts` + DI token), with one
directory per technology under `adapters/` ([project-structure.md](project-structure.md)).

| Responsibility                 | Technology                                                                                                 | Where it lives                                                                                                                                                              | Compose service (profile)                                                                                               |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Primary store                  | MongoDB (Mongoose)                                                                                         | `infrastructure/documents/` (tenant fence `tenant-scope.ts`), each module's `repositories/` and `schemas/`; outbox in `infrastructure/outbox/`                              | `mongodb` (single-node replica set `rs0`)                                                                               |
| Relational                     | PostgreSQL (`pg`) behind `RELATIONAL`, row-level security per tenant                                       | `infrastructure/relational/adapters/postgres/`; migrations in `apps/backend/src/infrastructure/vector/migrations/postgres/` (node-pg-migrate)                               | `postgres` (relational)                                                                                                 |
| Vector similarity              | pgvector behind `VECTOR`                                                                                   | `infrastructure/vector/adapters/pgvector/`                                                                                                                                  | `postgres` (relational)                                                                                                 |
| Full-text search               | Elasticsearch behind `SEARCH`                                                                              | `infrastructure/search/adapters/elasticsearch/`                                                                                                                             | `elasticsearch` (search); `kibana` (tools)                                                                              |
| Analytics store                | ClickHouse behind `OLAP`                                                                                   | `infrastructure/olap/adapters/clickhouse/`, `features/analytics/`, `features/tracking/`, `common/audit/`; DDL in the migrations beside each user (`migrations/clickhouse/`) | `clickhouse` (olap); `clickhouse-ui`, `superset` (tools)                                                                |
| Cache, lock, rate limit, dedup | Redis (ioredis) behind `CACHE`, `LOCK`, `RATE_LIMIT`, `DEDUP`                                              | `infrastructure/{cache,lock,ratelimit,dedup}/adapters/redis/`; shared client `infrastructure/connections/redis/`                                                            | `redis`; `redisinsight` (tools)                                                                                         |
| Key/value                      | Redis (default) or Aerospike behind `KV`                                                                   | `infrastructure/kv/adapters/{redis,aerospike}/`; Aerospike client `infrastructure/connections/aerospike/`                                                                   | `redis`; `aerospike` (kv-scale)                                                                                         |
| Object storage                 | S3 API behind `OBJECTS`: managed S3 in production, SeaweedFS locally                                       | `infrastructure/objects/adapters/s3/`                                                                                                                                       | `seaweedfs` (objects)                                                                                                   |
| Event bus                      | Apache Pulsar (default) or Kafka behind `MESSAGING`                                                        | `infrastructure/messaging/adapters/{pulsar,kafka}/`; relay in `infrastructure/outbox/outbox.relay.ts`                                                                       | `pulsar`; `kafka` (kafka); `pulsar-manager` (tools)                                                                     |
| Background jobs                | BullMQ (on Redis) behind `JOBS`                                                                            | `infrastructure/jobs/adapters/bullmq/`; Bull Board at `/api/queues` (`all` role, outside production, localhost only)                                                        | uses `redis`                                                                                                            |
| Durable workflows              | Temporal behind `WORKFLOW` (client in every role, worker in the worker role)                               | `infrastructure/workflow/adapters/temporal/`                                                                                                                                | `temporal`, `postgresql-temporal` (workflow); `temporal-ui` (tools)                                                     |
| Lake (optional)                | Iceberg tables in S3, Polaris catalog, Trino ([the lake](#data-platform-the-lake))                         | `data/`, `services/flink/`, read through the `WAREHOUSE` port (`infrastructure/warehouse/adapters/trino/`)                                                                  | `polaris`, `trino`, `debezium`, `kafka`, `flink-*` (lakehouse); `airflow`, `spark` (orchestration); `marquez` (lineage) |
| Stream processing              | Apache Flink (Java) or the Node `AnalyticsProcessor`, one at a time (`STREAM_ENGINE`)                      | `services/flink/` (`PulsarToClickHouseJob`), `features/analytics/processors/`                                                                                               | `flink-jobmanager`, `flink-taskmanager` (stream)                                                                        |
| Realtime                       | Event stream (SSE) behind `REALTIME`, presence (Socket.IO) behind `PRESENCE`; Redis between processes      | `infrastructure/realtime/`; `transport/realtime/`, run by the `realtime` role                                                                                               | `redis`                                                                                                                 |
| Relationship graph             | Neo4j Community behind `GRAPH` (openCypher only)                                                           | `infrastructure/graph/`; membership projection `features/membership-graph/`                                                                                                 | `neo4j` (graph)                                                                                                         |
| Service API                    | RPC over the proto contracts, served with Connect (Connect, gRPC, gRPC-Web on one port) + REST gap-fillers | `proto/`, `transport/rpc/`, each module's `controllers/`                                                                                                                    | `grpcui` (tools)                                                                                                        |
| Browser transport              | Connect protocol, straight to the backend's public and admin RPC listeners                                 | `transport/rpc/rpc-cors.ts`; client in `packages/sdk/src/client/`                                                                                                           | in the backend process                                                                                                  |
| Authentication                 | JWT + Passport (local, Google, GitHub), one `TokenVerifier`                                                | `foundation/auth/`, port `kernel/auth/token-verifier.port.ts`                                                                                                               | in the backend process                                                                                                  |
| Authorization                  | Rego policy, compiled to WebAssembly with OPA, behind `POLICY`                                             | `infrastructure/policy/adapters/opa-wasm/`, policy `apps/backend/policy/authz.rego`                                                                                         | in the backend process                                                                                                  |
| Secrets                        | HashiCorp Vault (KV, database creds) behind `SECRETS`                                                      | `infrastructure/secrets/adapters/{vault,env}/`, bootstrap `infra/vault/init.sh` + `policy.hcl`                                                                              | `vault`, `vault-init` (secrets)                                                                                         |
| Email / SMS                    | Nodemailer to SMTP (Mailpit locally) behind `MAIL`; SMS stub                                               | `infrastructure/mail/adapters/{smtp,log}/`, `foundation/notification/services/notification.service.ts`                                                                      | `mailpit`                                                                                                               |
| Private keys                   | EdDSA tokens, keyed HMAC and partner signatures behind ports: in process, or the Rust keys service         | `infrastructure/crypto/adapters/{local,native}/`, `services/rust/keys/`                                                                                                     | `keys` (keys)                                                                                                           |
| Tracing                        | OpenTelemetry SDK to OTel Collector to Jaeger (Tempo in a cluster)                                         | `tracing.ts`, `infra/otel/otel-collector.yaml`                                                                                                                              | `otel-collector`, `jaeger` (observability)                                                                              |
| Metrics and alerts             | Prometheus + Alertmanager + Grafana                                                                        | `kernel/observability/metrics.module.ts`, `kernel/observability/metrics.ts` (`:9464/metrics`, the ops port), `infra/prometheus/`, `infra/grafana/`                          | `prometheus`, `alertmanager`, `grafana` (observability)                                                                 |
| Logs                           | Pino behind the logger port (`createLogger`)                                                               | `kernel/observability/`                                                                                                                                                     | `loki` (observability); `dozzle` (tools)                                                                                |
| Console frontend               | React 19 + Vite SPA: helm (the console)                                                                    | `apps/frontend/helm/`                                                                                                                                                       | not in compose                                                                                                          |
| Public site frontend           | Next.js 15 App Router (`harbor`)                                                                           | `apps/frontend/harbor/`                                                                                                                                                     | not in compose                                                                                                          |

### Adapter selection

Each capability picks its adapter from one environment variable, validated in
`config/env.validation.ts`, so a deployment changes technology without a code
change and a capability it does not use costs nothing:

| Variable             | Values (default first)           | Variable              | Values (default first)        |
| -------------------- | -------------------------------- | --------------------- | ----------------------------- |
| `CACHE_ADAPTER`      | `redis`, `disabled`              | `SEARCH_ADAPTER`      | `elasticsearch`, `disabled`   |
| `KV_ADAPTER`         | `redis`, `aerospike`, `disabled` | `OLAP_ADAPTER`        | `clickhouse`, `disabled`      |
| `LOCK_ADAPTER`       | `redis`, `disabled`              | `OBJECTS_ADAPTER`     | `s3`, `disabled`              |
| `RATE_LIMIT_ADAPTER` | `redis`, `disabled`              | `WORKFLOW_ADAPTER`    | `temporal`, `disabled`        |
| `DEDUP_ADAPTER`      | `redis`, `disabled`              | `SECRETS_ADAPTER`     | `env`, `vault`                |
| `GRAPH_ADAPTER`      | `disabled`, `neo4j`              | `MAIL_ADAPTER`        | `smtp`, `log`                 |
| `REALTIME_ADAPTER`   | `redis`, `local`                 | `KEYS_ADAPTER`        | `local`, `native`             |
| `VECTOR_ADAPTER`     | `pgvector`, `disabled`           | `MESSAGING_ADAPTER`   | `pulsar`, `kafka`, `disabled` |
| `STREAM_ENGINE`      | `node`, `flink`                  | `HUMAN_CHECK_ADAPTER` | `disabled`, `turnstile`       |
| `FLAGS_ADAPTER`      | `defaults`, `flagd`              | `WAREHOUSE_ADAPTER`   | `disabled`, `trino`           |

A `disabled` adapter throws `CapabilityDisabledError` from every call and
reports health `disabled` (up, with `disabled: true`), because switching a
capability off is a configuration choice that must never fail a health
check. The exception is the cache: cached data is optional by definition, so
the disabled cache is a pass-through (every read misses, writes are dropped,
`getOrLoad` runs the loader). `local` realtime, `env` secrets and `log` mail are the single-node or
development stand-ins: in-process delivery only, no dynamic credentials,
and mail written to the log.

---

## The choices in short

What was chosen where another answer was reasonable, and what would change it.
_Optional_: built and tested, off until its setting is on. The sections below
say how each is used.

| Decision                                                         | State    | Why                                                                                                         | What it costs                                       | Look again when                                                                                         |
| ---------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| The browser asks over Connect, the server answers over SSE       | In use   | Plain HTTP both ways, one typed contract, and `Last-Event-ID` resumes a stream; Socket.IO only for presence | Two mechanisms to know; a stream holds a connection | A feature needs many messages from the browser a second                                                 |
| Admin calls are services of their own on a listener of their own | In use   | A public route cannot reach them by a mistake in a path                                                     | Two listeners, and a service per tier               | Never: a tier is cheap to keep                                                                          |
| The policy is Rego, compiled into the backend                    | In use   | One place for the rules, tested alone, and no call that can fail on every request                           | A rule changes with a release                       | Rules must change without a release, or a second service asks the same ones                             |
| Partners call REST that the gateway makes from the protos        | In use   | One contract; no hand-written second API that drifts                                                        | Only what `google.api.http` can say                 | A partner needs what it cannot                                                                          |
| Domain events leave through an outbox                            | In use   | The write and its event stand or fall together                                                              | Seconds of delay, a relay to run                    | An event may be lost: tracking already goes around it                                                   |
| Kafka gets a copy from Debezium, the application keeps to Pulsar | Optional | The hot path has no second broker that can hold it up                                                       | A connector to watch                                | Pulsar goes: the `kafka` adapter is there                                                               |
| Tenants share the stores, each with quotas                       | In use   | One thing to run; a fence in every store keeps rows apart                                                   | A noisy neighbour is limited, not gone              | A contract asks for a store of one's own, or for a region (recorded on the tenant, used by nothing yet) |
| User events are not kept as a store                              | In use   | Nothing read them, and they were one more copy of names and emails                                          | No history of a user but the audit log              | A product needs that history                                                                            |
| Two Redis: state and cache                                       | In use   | What must survive (revoked tokens, jobs) is not evicted for what need not                                   | Two instances in production                         | Never: both can point at one locally                                                                    |
| Gold numbers come from ClickHouse, the lake serves exports       | In use   | A screen waits for a store that answers in milliseconds                                                     | The numbers exist twice                             | Exports must be instant                                                                                 |
| Object storage is SeaweedFS locally and S3 in production         | In use   | Apache licence, one small binary, the same API                                                              | Not every S3 feature locally                        | A test needs one of those                                                                               |
| Neo4j holds who invited whom                                     | Optional | Chains of any length are one short query, and it shows a graph beside the others                            | A store more, rebuilt from events, for one screen   | Two hops are all anyone asks: a join does that                                                          |
| One region, restored from backups                                | In use   | Four hours to come back, five minutes lost at most, for the price of the copies                             | A region that fails takes the product with it       | Four hours are too long for somebody paying                                                             |
| harbor renders on a Node server                                  | In use   | Static, streamed and cached pages side by side                                                              | A server to run for a public site                   | It becomes a brochure: export it                                                                        |
| Shared design tokens, not shared components                      | In use   | harbor renders on the server, helm's controls run only in a browser                                         | A button is made twice                              | Both sides are the same kind of application                                                             |
| Consent is asked where the region is unknown                     | In use   | The careful answer costs numbers, the other one a fine                                                      | Fewer visits counted                                | A lawyer has said which regions differ                                                                  |

---

## Data storage

### MongoDB vs PostgreSQL

|               | MongoDB                                                                                                                                                                                                      | PostgreSQL                                                                                                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What          | Document store, the system of record                                                                                                                                                                         | Relational ACID database with the pgvector extension                                                                                                                  |
| Holds         | Users (`foundation/user/schemas/user.schema.ts`), their credentials (`foundation/identity/`), the `tenants` directory, the `outbox` collection, analytics event logs, the points ledger (`features/points/`) | The pgvector `vector_embeddings` table and every row-level-security policy, created by the migrations (`apps/backend/src/infrastructure/vector/migrations/postgres/`) |
| Use for       | Flexible or nested documents whose shape evolves, event logs, the outbox (business write + outbox row in one Mongo transaction)                                                                              | Relational or money-adjacent data: orders, payments, ledgers, invariants enforced by constraints and multi-table transactions; embeddings                             |
| Don't use for | Multi-row financial invariants, cross-entity joins, strict schemas: use PostgreSQL                                                                                                                           | High-churn schemaless payloads and event logs: use MongoDB                                                                                                            |

Rule: **if losing or double-counting a row costs money, it goes in PostgreSQL**,
because constraints and multi-row transactions enforce the invariant. If the
shape of the data is the volatile part, it goes in MongoDB. The points ledger is
in MongoDB because points are not money and the one invariant it needs (one
writer per entry number) is a unique index; a ledger of money needs double
entry across accounts, and belongs in PostgreSQL.

MongoDB runs as a replica set (`--replSet rs0`, also in compose) because the
outbox write in `foundation/user/commands/*.command.ts` runs in
`DocumentsPort.withTransaction()`, a MongoDB transaction, which needs one. PostgreSQL schema changes go
through migrations (`make migrate`) and nothing else. There is no ORM: the only
table is the vectors', whose SQL (`<=>`, `hnsw.iterative_scan`, `SET ROLE`) an
ORM would pass through as text anyway.

### Event sourcing: points only

- **What**: the points ledger (`features/points/`) stores what happened, one immutable entry each, and computes a balance from the entries. Everything else in the backend stores its current state.
- **Use when**: the questions are about the past ("what did they have on Monday, and why") and every change must be explained, as with a ledger. **Not for**: state nobody asks the history of. Users, tenants and keys stay rows; who changed them is in the audit trail.
- **Not the outbox**: the outbox announces a change that is stored elsewhere and drops its rows after 7 days; here the entries are the only truth.
- **Two writers at once**: an entry's number is unique per person. Both read the same balance and ask for the same next number, one is refused, reads again and decides again. No lock, and the last points are never spent twice.
- **Reading stays cheap**: a snapshot every 50 entries, so a balance reads one snapshot and at most 50 entries. Snapshots can be deleted at any time; a change to how a balance is computed raises `POINTS_STATE_VERSION`, and the old ones are passed over.
- **Changing an entry's shape**: old entries are never rewritten. Each carries its version, and `upcast` (`domain/points-events.ts`) turns an old one into today's shape as it is read.
- **Undoing**: another entry with the opposite amount, never a change to the first.
- **Being forgotten**: entries hold amounts and an id. Their free text is encrypted with a key per person, wrapped by the seal key; an erasure deletes the key, the text cannot be read again, and the totals still add up.

### Redis vs Aerospike

|               | Redis                                                                                                                                                                                                                                                                                                                                                                                                                                          | Aerospike                                                                                                                   |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| What          | In-memory data-structure store                                                                                                                                                                                                                                                                                                                                                                                                                 | Distributed KV store, index in RAM and data on SSD, per-record TTL                                                          |
| Holds         | Every `cache`, `lock`, `ratelimit` and `dedup` key: user profile cache (5 min; never used for access decisions, which the token verifier reads from MongoDB on every call), tenant record cache (60 s), analytics stats cache (30 s), projection-rebuild leases, login, RPC-login, sign-up and HTTP throttler counters, consumer and signature-nonce dedup claims; the `kv` keys by default; BullMQ queues; the realtime Redis adapter channel | The `kv` keys when `KV_ADAPTER=aerospike`: revoked token ids, refresh tokens, lockout markers, one-time OAuth sign-in codes |
| Use for       | Caching (the cache instance, may evict), and state with a TTL that must survive a restart: queues, counters, locks, dedup, token revocations (the state instance: `noeviction`, AOF, a replica; [deployment.md](deployment.md#redis))                                                                                                                                                                                                          | Pure KV that is latency-critical and expected to outgrow one Redis node's memory                                            |
| Don't use for | Datasets larger than RAM, strict sub-ms p99 at very high concurrency: use Aerospike                                                                                                                                                                                                                                                                                                                                                            | Rich structures (lists, sorted sets), queues, Lua scripts: use Redis                                                        |

Rule: **default to Redis.** Reach for Aerospike only when the workload is pure
KV, latency-critical and larger than a Redis node's memory; the `kv` port
makes that a `KV_ADAPTER` switch, not a code change.

The Aerospike client is optional:
`infrastructure/connections/aerospike/aerospike-connection.module.ts` loads the
package with a dynamic `require` and yields a `null` client when the package or
server is missing. It reads `AEROSPIKE_HOSTS`, a comma-separated `host:port`
list (default `localhost:3000`).

### Elasticsearch vs pgvector

|               | Elasticsearch                                                                                                                                              | pgvector                                                                                                                                               |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| What          | Inverted-index search engine                                                                                                                               | Vector similarity inside PostgreSQL                                                                                                                    |
| Holds         | The users index, kept in sync by `foundation/user/processors/user.processor.ts` and queried by `foundation/user-directory/services/user-search.service.ts` | `vector_embeddings.embedding vector(384)` (collection `user-profile`) with an HNSW cosine index, served by the `UserAdminService.ListSimilarUsers` RPC |
| Use for       | Full-text search, fuzzy matching, typo tolerance, facets, keyword relevance scoring                                                                        | Semantic similarity ("find users like this one", RAG retrieval), filtered by ordinary SQL `WHERE` clauses                                              |
| Don't use for | Similarity by meaning, where keywords miss synonyms: use pgvector                                                                                          | Keyword or fuzzy lookups: use Elasticsearch                                                                                                            |

The embeddings are derived deterministically from the user profile inside
`foundation/user-directory/services/user-similarity.service.ts`; no embedding model is
called. Both
indexes are derived data and can be rebuilt from MongoDB.

### ClickHouse (analytics store)

- **What**: columnar OLAP database.
- **Use when**: append-only analytics: event counts, funnels, time-series aggregations over millions of rows.
- **Not for**: rows you UPDATE/DELETE individually, transactional reads or single-row lookups: use MongoDB or PostgreSQL.
- **Tables** (`apps/backend/src/**/migrations/clickhouse/`): `logs.analytics_events_v2` and the `logs.analytics_minutely_v2` materialized view into `logs.analytics_minutely_v2_agg` (written by `features/analytics/services/analytics-sink.service.ts`), `logs.user_behavior_v2` (tracking, `features/tracking/services/tracking-sink.service.ts`), `logs.audit_log_v2` (`common/audit/`). With `STREAM_ENGINE=flink` the Flink job writes `logs.analytics_events_v2` instead of the processor.
- **Deduplication**: the event tables are `ReplacingMergeTree`s keyed on `event_id` and read with `FINAL`, because every writer is at-least-once ([architecture.md](architecture.md#clickhouse-deduplication)).
- **Accounts**: migrations, the backend and the backup each have their own; the backend's cannot change the audit log (`0007-backend-role`, `0008-audit-event-id`).
- **Tenancy**: every `logs.*` table leads its `ORDER BY` with `tenant_id`; the OLAP port's fence is in [architecture.md](architecture.md#store-fences).
- **BI**: Superset (`superset`, tools profile) and the Grafana ClickHouse datasource query it directly; reference queries live in `infra/clickhouse/queries/`.

### Neo4j (relationship graph)

- **What**: a graph database: people are nodes, "invited" is a relationship between two of them.
- **Use when**: the question follows relationships an unknown number of steps ("who invited them, and who invited that one"). **Not for**: a fact about one user, or a list with a filter: use MongoDB.
- **In use**: the membership graph (`features/membership-graph/`), shown on the console's Users page. A copy: MongoDB holds who invited each user, so it is rebuilt and never backed up ([architecture.md](architecture.md#rebuilding-a-read-model)).
- **What it costs**: one more store to patch, watch and rotate a password for. `components/neo4j` asks for 0.1 CPU, 1 GiB of memory (at most 1.5 GiB) and a 10 GiB volume, day and night, for a view that is opened now and then. Its community edition is one instance: no failover, no online backup, and a node drain is a short outage. A cluster needs the paid edition or Aura.
- **Decision**: off by default, and no overlay includes it. For chains as short as these, a `$graphLookup` on `users.invitedBy` in MongoDB would answer too, without another server; Neo4j earns its cost once there are more kinds of relationship to follow, or questions across many of them (shortest path, who is connected to whom). Until then it stays the example of a graph behind the `GRAPH` port, ready to switch on.

### SeaweedFS (object storage)

- **What**: S3-compatible object storage. **Use when**: uploads, images, exports, anything blob-shaped. **Not for**: structured data or small hot values.
- **In use**: user avatar upload and presigned URL routes in `foundation/user/controllers/user.controller.ts`, and the CSV files of metric exports (`features/metrics-export/`), through the `OBJECTS` port. Configured by the `S3_*` variables ([development.md](development.md#environment-variables)).
- **Production**: a managed S3 service (AWS S3, Cloudflare R2, GCS in S3 mode) through the same S3-protocol adapter (`OBJECTS_ADAPTER=s3`, the `S3_*` variables pointing at the provider). SeaweedFS serves local development and tests only, so set `S3_REGION` to the bucket's region on AWS ([deployment.md](deployment.md#production-configuration)).
- **Why not MinIO**: its community edition stopped publishing images and binaries in 2025 and is AGPL-3.0. SeaweedFS is Apache-2.0, publishes its images, and runs as one process here.

---

## Messaging and async

### Event bus: Pulsar behind the MessagingPort

- **What**: distributed pub/sub broker, the cross-service event bus.
- **Use when**: a fact happened that other services or sinks may care about (`identity.user.created`, analytics events). Domain events are always published **via the outbox** (`infrastructure/outbox/`); business code never calls a producer directly.
- **Not for**: internal background work (BullMQ), request/response (gRPC), orchestration (Temporal).
- **Topics**: logical names `user-events`, `analytics-events`, `tracking-events`, `audit-events`, `tenant-events`; the Pulsar adapter maps each to `persistent://<PULSAR_NAMESPACE>/<topic>` (and its dead-letter topic to `…-DLQ`), Kafka uses the name as is, so topic constants carry no technology. Consumers: [architecture.md](architecture.md#event-pipeline).

The broker is behind a broker-agnostic port in `infrastructure/messaging/`:

| File                                                        | Role                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `messaging.port.ts`                                         | `MessagingPort` (`publish` / `subscribe` / `close`), the `MESSAGING` token, `MESSAGING_HANDLER_TIMEOUT_MS` and the delivery contract (bounded, key-ordered concurrency per subscription). Handler contract: resolve = ack, throw = redelivery with a doubling delay, after the last redelivery `<topic>-DLQ`, with the name of the subscription that gave it up, in every adapter; redelivery policy in [architecture.md](architecture.md#reliability-patterns) |
| `event-handler.decorator.ts`, `event-handlers.service.ts`   | `@EventHandler`: a method is a consumer; the worker role finds and subscribes them                                                                                                                                                                                                                                                                                                                                                                              |
| `event-decoder.ts`                                          | JSON decoding against the event's contract, the envelope's tenant, and what is poison                                                                                                                                                                                                                                                                                                                                                                           |
| `consumer-runtime.ts`                                       | `ConsumerRuntime`: keeps subscriptions alive (backoff, resubscribe) and reports their health                                                                                                                                                                                                                                                                                                                                                                    |
| `idempotency.ts`                                            | `Idempotency`: claim-then-commit dedup (`once`, `onceEach`)                                                                                                                                                                                                                                                                                                                                                                                                     |
| `messaging.envelope.ts`                                     | CloudEvents binary-mode envelope and W3C trace propagation, shared by every adapter                                                                                                                                                                                                                                                                                                                                                                             |
| `adapters/pulsar/`, `adapters/kafka/`, `adapters/disabled/` | Pulsar (default; client from `connections/pulsar/`), Kafka (own kafkajs client, `KAFKA_BROKERS`), and `disabled`                                                                                                                                                                                                                                                                                                                                                |
| `messaging.module.ts`                                       | `MessagingModule.forRoot()`; selects the adapter from `MESSAGING_ADAPTER` and opens the Pulsar connection only for `pulsar`                                                                                                                                                                                                                                                                                                                                     |

Rules:

- Only `outbox.relay.ts`, `ConsumerRuntime`, `TrackingService` and `OpsAdminRpcController` (dead messages) inject `MESSAGING`; every processor subscribes with `@EventHandler`. The user and analytics services write the outbox and never touch the broker.
- The Pulsar client (`PULSAR_CLIENT`, `connections/pulsar/`) is reached only by the Pulsar adapter; dependency-cruiser blocks modules from importing connections.
- Adding another broker means one adapter implementing the port and passing `messaging.conformance.ts`, an entry in `messaging.module.ts` and the value in the `MESSAGING_ADAPTER` `valid()` list; consumers do not change.

Delivery guarantees (outbox relay, consumer DLQ, replay safety):
[architecture.md](architecture.md#reliability-patterns).

### Background jobs vs durable workflows: BullMQ vs Temporal

|               | BullMQ                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Temporal                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What          | Redis-backed job queue                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Durable workflow engine                                                                                                                                                                                                                                                                                                                                                                                              |
| Runs          | Queues `notification` (3 attempts, exponential backoff from 2 s), `outbox-maintenance` (the outbox sweep), `user-maintenance`, `projection-rebuild`, `metrics-export` and `dead-letter` (replayed with `make jobs-dlq-replay`). The welcome email uses the deterministic job id `welcome-<userId>`, also its key in the notification ledger, so it is sent once; the job carries the tenant, the user and the template name only, and `NotificationTemplates` reads the address when it is sent, so neither the queue nor the dead-letter queue (kept 14 days) holds personal data | `userOnboardingWorkflow`: a durable timer (`ONBOARDING_FOLLOWUP_DELAY_MS`) then a follow-up email activity (retried with a growing pause, 2 s to 5 minutes, for at most 24 hours). Started by `OnboardingService` on `identity.user.created`                                                                                                                                                                         |
| Use for       | Short, retryable, fire-and-forget jobs: send an email, resize an image                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Long-running, multi-step, stateful work: sagas with compensation, human-in-the-loop steps, durable timers, anything that must survive a deploy mid-flight                                                                                                                                                                                                                                                            |
| Don't use for | Multi-step orchestration where a later step depends on an earlier result and the process can take hours: use Temporal                                                                                                                                                                                                                                                                                                                                                                                                                                                              | A single retryable task; the worker, task queue and versioning overhead is not worth it: use BullMQ                                                                                                                                                                                                                                                                                                                  |
| Where         | `JOBS` port, `infrastructure/jobs/`; each owning module declares its queues and their policies with `JobsModule.forFeature()`; Bull Board at `/api/queues` (`all` role, outside production, localhost only)                                                                                                                                                                                                                                                                                                                                                                        | `WORKFLOW` port, `infrastructure/workflow/`: client (`adapters/temporal/temporal-client.provider.ts`) and the worker-role workers (`workflow-worker.module.ts`, `adapters/temporal/temporal-worker.service.ts`, one per registered queue); the workflows and activities belong to their module (`foundation/onboarding/workflows/`), registered with `WorkflowModule.forFeature` / `WorkflowWorkerModule.forFeature` |

Decision question: **"if the process crashes halfway, does partial completion
matter?"** Yes: Temporal. No, the whole job is safe to retry: BullMQ. Rule of
thumb for duration: BullMQ for jobs of seconds to minutes, Temporal for work of
minutes to days.

Dead-lettering of exhausted jobs: [architecture.md](architecture.md#dead-letter-handling).

### Stream processing: Flink

- **What**: stream processing engine (Java, `services/flink/`, compose `stream` profile).
- **In use**: `PulsarToClickHouseJob` reads `analytics-events` on its own subscription (`flink-analytics-clickhouse-<env>`, created at the earliest retained message), takes the tenant from the envelope (`ce_tenantid`), and micro-batches rows into `logs.analytics_events_v2`. A body that is not an event, an event without `eventId`, `eventType` or envelope tenant, and one whose body names another tenant are skipped, counted (`analytics.*` operator metrics) and logged, never thrown: a thrown error restarts the job on the same message forever. Every parameter is required (`--env`, the Pulsar URLs and topic, `--ch-url`, `--ch-user`, `--ch-table`; the password from `CLICKHOUSE_PASSWORD`), so a job never falls back to localhost.
- **One owner (`STREAM_ENGINE=node|flink`, default `node`)**: one engine writes analytics events to OLAP in steady state. `node`: `AnalyticsProcessor` subscribes and writes, skipping a redelivery by its claim on the domain `eventId`; the Flink job is not submitted. `flink`: `AnalyticsProcessor` does not subscribe (it logs `analytics.olap-writer-external` once at startup) and the Flink job writes; the console's live `analytics_digest` push then stops, since only the processor sends it. Why one owner: the table deduplicates by `event_id`, so two writers never double a count, but they double the write work, and a second table would split the read model the console queries. The Flink path is at-least-once through its checkpoints (every 10 s); a restart replays rows since the last checkpoint, and the table collapses them. Switching engines: [architecture.md](architecture.md#stream-engine-handover).
- **Use when**: continuous transformation of a stream that one Node consumer cannot keep up with: windowing, joins, enrichment.
- **Not for**: one-off batch jobs or per-request logic.

## Data platform: the lake

ClickHouse answers the console, fast, and forgets after its retention. The lake
keeps the history in open files that any engine can read, for questions nobody
planned for and for rebuilding what was derived. It is optional (compose profile
`lakehouse`) and no user request waits for it.

Follow one visitor through all of it: `make data-tour`. The way itself, drawn:
[architecture.md](architecture.md#on-into-the-lake).

| Layer                                                  | Choice                    | In a sentence                                         |
| ------------------------------------------------------ | ------------------------- | ----------------------------------------------------- |
| Files                                                  | S3 (SeaweedFS locally)    | The shelves: cheap, and they never run out            |
| [Tables](#tables-apache-iceberg)                       | Apache Iceberg            | The index that turns files on shelves into tables     |
| [Catalog](#catalog-apache-polaris)                     | Apache Polaris            | The reception desk: where is a table, who may open it |
| [Changes](#changes-debezium-kafka-and-apicurio)        | Debezium, Kafka, Apicurio | A camera on the database's own diary                  |
| [Streams](#streams-into-tables-flink)                  | Apache Flink              | The conveyor belt that never sleeps                   |
| [Asking](#asking-trino)                                | Trino                     | One SQL counter in front of many stores               |
| [Models](#models-dbt)                                  | dbt                       | The recipes, from raw to served, with their tasting   |
| [Watching bronze](#watching-bronze-great-expectations) | Great Expectations        | The inspector at the delivery door                    |
| [Schedule](#schedule-apache-airflow)                   | Apache Airflow            | The timetable, and who missed the train               |
| [Heavy lifting](#heavy-lifting-apache-spark)           | Apache Spark              | The night shift that moves the heavy boxes            |
| [Lineage](#lineage-openlineage-and-marquez)            | OpenLineage, Marquez      | The family tree of each table                         |
| [Charts](#charts-apache-superset)                      | Apache Superset           | The shop window                                       |

### A lake or a warehouse

ClickHouse is the warehouse here and stays the one the console asks. What else
could hold history:

|                         | Where the data lives       | Strong at                                              | Weak at                                    | Take it when                                     |
| ----------------------- | -------------------------- | ------------------------------------------------------ | ------------------------------------------ | ------------------------------------------------ |
| ClickHouse              | its own disks              | answers in milliseconds, very fast writes              | history costs disks; joins of large tables | the app shows the numbers                        |
| Apache Doris, StarRocks | their own disks, or a lake | joins of large tables, updates, the MySQL protocol     | smaller communities outside Asia           | one engine should serve the app and the analysts |
| Snowflake, BigQuery     | the vendor's               | nothing to run, any size                               | the bill, and leaving                      | there is a budget and nobody to run servers      |
| Hadoop (HDFS, Hive)     | its own cluster            | very large, on own hardware                            | slow, a team to keep it alive              | it is there already                              |
| **Iceberg on S3**       | open files in a bucket     | cheap history, any engine reads it, no vendor holds it | seconds, not milliseconds                  | history should outlive the engine that wrote it  |

### Tables: Apache Iceberg

A list, kept beside the files, of which files make up a table right now. Each change writes a new list, and the last step swaps one for the other.

- **Without it**: a folder of Parquet files. Whoever reads while somebody writes sees half of it, a delete rewrites the folder by hand, and yesterday's state is gone.
- **Use when**: files on object storage should behave like a table: atomic changes, new columns, reading as of last week.
- **Not for**: single rows by key, or many small updates a second; that is a database.
- **Instead of**: Delta Lake, strongest inside Databricks; Hudi, built for frequent upserts, which bronze has none of. Flink, Spark, Trino and ClickHouse all read Iceberg.
- **Here**: `lake.bronze`, `lake.silver` and `lake.gold`; the contracts of bronze are `data/lake/bronze.sql`.
- **Watch**: `LakeSmallFiles`: each checkpoint adds files, and the night's run joins them.
- **Try it**: `SELECT * FROM lake.bronze."tracking_events$snapshots"`: every version the table had.

### Catalog: Apache Polaris

Answers two questions for every engine: which list is the current one of this table, and may you have it.

- **Without it**: each engine keeps its own idea of a table, and two that write at once lose one of the two changes.
- **Use when**: more than one engine uses the tables.
- **Not for**: one engine alone; its own catalog is enough.
- **Instead of**: Hive Metastore, which brings its own old protocol; Nessie, which adds branches nobody here needs; AWS Glue, when everything is on AWS. Polaris speaks Iceberg's own REST protocol, so no engine needs a plugin.
- **Here**: `data/polaris/init.sh` gives Flink, Trino and Spark a login each, so one can be taken away without the others noticing.
- **Watch**: it is quiet when it works; `LakeJobStalled` and `LakeSourceUnanswered` fire when it does not. Back up its database with the bucket.
- **Try it**: `SHOW TABLES FROM lake.gold` in Trino: the answer is Polaris's.

### Changes: Debezium, Kafka and Apicurio

MongoDB writes each change into a diary (the oplog) for its replicas. Debezium reads along as if it were one, and puts each change into Kafka, which keeps it for a week; Apicurio keeps the shape of the messages and refuses a new one that old readers could not read.

- **Without it**: the app sends its changes twice, to its database and to the lake, and one day only one of the two arrives.
- **Use when**: another system needs every change of a database, and the app should not know about it.
- **Not for**: telling other services what happened: that is an event with a contract ([the outbox](architecture.md#outbox-atomic-event-delivery)), not a table's row.
- **Instead of**: asking for new rows every minute, which misses deletes and what changed twice; Flink CDC, which has no topic that others can read or that can be read again.
- **Here**: `data/debezium/outbox.json` takes only inserts of the outbox and leaves personal data behind. Avro is used here only: the app's events keep their protobuf contracts, which `buf breaking` guards.
- **Watch**: `CdcNearOplogEnd`: the diary is a ring. Whoever reads too slowly finds the page overwritten. And `CdcNotRunning`.
- **Try it**: `curl -s localhost:8083/connectors/outbox/status`; the shapes: `docker exec tropis_debezium curl -s schema-registry:8080/apis/registry/v3/search/artifacts`.

### Streams into tables: Flink

Reads without end and remembers how far it is. Every few seconds it writes that down together with what it wrote (a checkpoint), so after a crash it goes on from there.

- **Without it**: a consumer that dies between writing a row and saying so writes it again, or not at all.
- **Use when**: a stream has to arrive completely, or be joined and counted while it flows.
- **Not for**: work that runs once a day.
- **Instead of**: Spark Structured Streaming, which works in small batches; Kafka Connect's Iceberg sink, which reads no Pulsar and could not make people unknown on the way.
- **Here**: `TrackingToLakeJob` (Pulsar) and `OutboxToLakeJob` (Kafka), in `services/flink`. A row is visible in the lake with its checkpoint: 10 s here, 60 s in production.
- **Watch**: `LakeJobStalled`, and `LakeBehind` for the result.
- **Try it**: http://localhost:8081 → a job → _Checkpoints_. Kill `tropis_flink_tm` while events arrive, start it again, and count: none is missing.

### Asking: Trino

Speaks SQL and owns no data: it goes to the lake and to ClickHouse, and joins what it finds.

- **Without it**: a copy of everything in one place before the first question.
- **Use when**: a person asks something new, or a question spans two stores.
- **Not for**: a request of the app: an answer takes seconds, and Trino may be off.
- **Instead of**: DuckDB, very good for one person on one machine; Spark SQL, slow to begin; Athena, which is Trino run by AWS.
- **Here**: catalogs `lake` and `clickhouse` (`data/trino/catalog`). None for MongoDB or PostgreSQL: it would go past the tenant fence of their repositories. Who may read what is its file-based access control: tenants get `gold` with a row filter on their group. OPA could decide the same and would be one more service to be up for every query.
- **Watch**: `LakeSourceUnanswered{source="trino"}`; it is the hungriest part at rest.
- **Try it**: `docker exec -it tropis_trino trino --catalog lake`.

### Models: dbt

Each table is one `SELECT` in a file. dbt finds out which reads which, builds them in that order and tests each before the next one uses it.

- **Without it**: views and scripts that call each other in an order only one person knows, and a wrong number that is found by the customer.
- **Use when**: tables are made from tables, with SQL.
- **Not for**: moving data in or out, or logic SQL cannot say.
- **Instead of**: SQLMesh, which plans changes better and is known to few; stored procedures, which have no tests and no history.
- **Here**: `data/dbt`: silver keeps each event once, gold answers one question per table, and `serving` copies gold into ClickHouse.
- **Watch**: `GoldStale` and `LakeRunFailed`.
- **Try it**: `data/dbt/models/gold/signup_funnel.sql`, then `SELECT * FROM lake.gold.signup_funnel`.

### Watching bronze: Great Expectations

Asks of what arrived whether it is plausible.

- **Without it**: a tracker that broke on Friday is a dip in a chart on Monday, and an email that found a way past the jobs stays in every table.
- **Use when**: data comes from outside, where nobody promises its shape.
- **Not for**: whether a model is right; that is what dbt's tests ask.
- **Instead of**: Soda, much the same, with its better half behind a licence; dbt tests alone, which see single rows and not a tenant that went silent.
- **Here**: `data/quality/bronze_checks.py`. Personal data in bronze fails the night's `lake_reconcile`; a silent tenant is news. Neither holds back the models: what one client sends must not stop the numbers of all.
- **Watch**: `LakeRunFailed` for `lake_reconcile`.
- **Try it**: http://localhost:8088/dags/lake_reconcile → `bronze_is_private` → its log.

### Schedule: Apache Airflow

Runs steps at their time and in their order, tries again what failed, and remembers every run.

- **Without it**: cron: it says neither that the 3 o'clock job failed nor that the 4 o'clock one worked with nothing.
- **Use when**: data is worked on by the clock.
- **Not for**: a process of the app, such as an order or a sign-up. Those stay in Temporal ([why](#background-jobs-vs-durable-workflows-bullmq-vs-temporal)): a pipeline that failed is run again tomorrow, an order is not.
- **Instead of**: Dagster, nicer to develop with and less known; Prefect; dbt Cloud, which runs only dbt.
- **Here**: `data/airflow/dags/lake.py`: `lake_models` each hour, `lake_reconcile` and `lake_maintain` each night, two more by hand.
- **Watch**: `LakeRunFailed`.
- **Try it**: http://localhost:8088 → a DAG → _Graph_.

### Heavy lifting: Apache Spark

Cuts a big job into pieces and puts on disk what does not fit in memory.

- **Without it**: the backfill of a year ends when Trino's memory does.
- **Use when**: a whole history is read or rewritten.
- **Not for**: questions somebody waits for.
- **Instead of**: Trino, fast and bound to its memory; Flink in batch mode, which lacks Iceberg's upkeep procedures; DuckDB, up to one machine.
- **Here**: `data/spark`: keeping the tables tidy, forgetting erased people, backfills. In a cluster it is off between runs (KEDA). The scripts are thin clients (Spark Connect), so Airflow needs no Java and no key to the bucket.
- **Watch**: `LakeSmallFiles`, and `LakeRunFailed` for `lake_maintain`.
- **Try it**: the DAG `lake_backfill` with a first and a last day.

### Lineage: OpenLineage and Marquez

Each tool reports what it read and what it wrote, in one format; Marquez draws the map.

- **Without it**: "may I change this column?" is answered by searching every repository.
- **Use when**: more than one team or tool builds on the tables.
- **Not for**: running anything: it only watches.
- **Instead of**: OpenMetadata and DataHub, which are whole data catalogues and need a search cluster each.
- **Here**: Airflow, dbt, Debezium and both Flink jobs report. Marquez's last release is of 2024 and has no arm64 image, so an Apple chip emulates it; it stays local and optional.
- **Watch**: nothing. A report is given up after 2 s and never fails a run.
- **Try it**: `make up-lineage`, then http://localhost:3300 → `gold.signup_funnel`.

### Charts: Apache Superset

Charts and dashboards on SQL, for people who do not write any.

- **Without it**: every new question is a ticket for a developer.
- **Use when**: colleagues look into the product's numbers.
- **Not for**: a tenant's everyday numbers: the console shows them those. Whoever of a tenant does get an account sees that tenant's rows and nothing else. And operations, which is Grafana.
- **Instead of**: Metabase, simpler, with less in the free edition and its dashboards in a database rather than in Git; Looker and Tableau, which are bought.
- **Here**: reads gold in ClickHouse. The dashboards are files in `data/superset/dashboards`, loaded at each start.
- **Watch**: it holds nothing that Git does not, except charts made in its UI.
- **Try it**: http://localhost:3200/superset/dashboard/product-overview (admin / tropis_dev_password).

### Decisions about the lake

- **Tracking comes from the bus, not from Debezium.** It is published straight to Pulsar and never passes the outbox, so there is no database change to capture. `TrackingToLakeJob` reads `tracking-events` on a subscription of its own.
- **Domain events come from the outbox, not from the bus.** The relay stops an aggregate at an event it cannot publish; history should not have that gap. The chain is outbox → Debezium → Kafka → `OutboxToLakeJob` → `bronze.domain_events`.
- **Whole outbox rows, not Debezium's outbox event router.** The router makes a schema from each payload and stopped the connector at the first event shaped unlike the one before (tried with 3.8).
- **Personal data is taken off twice.** Debezium's `field.exclude.list` drops it before Kafka stores it, and `OutboxRows` writes only fields it lists. `OutboxRowsTest` reads the proto contracts: a new field fails the build until someone says what it is. Free text that a client sends (a page's address, `props`, analytics `metadata`) can hold an email anywhere, so the jobs write `[email]` over each one they see. User ids do stay in Kafka, for a week.
- **Bronze is append-only; silver removes duplicates.** A job submitted anew reads again from its subscription, so a row can be there twice, and Iceberg has no primary key that would refuse it. An upsert sink could, at the price of a delete file per commit that every reader then has to apply.
- **New rows are found by when their file was written,** not by the event's time: rows that arrive days late, after an outage, are old by their own clock. A file is seen only once it is committed, so silver looks an hour back, and `lake_backfill` commits each day by itself.
- **Silver merges, though its rows never change.** A dbt that was killed leaves its statement running in Trino. Two plain inserts would both commit and leave every row twice; of two merges, Iceberg refuses the later one.
- **Gold is copied into ClickHouse,** so dashboards need no Trino. A request that needed the lake would wait seconds and fail when it is off, so only a job of the app reads it: the export below.
- **An export of the metrics is a job on Trino, not a query on the copy in ClickHouse.** An admin asks for one metric and a period (`MetricsAdminService`), the worker reads gold through the `WAREHOUSE` port, writes a CSV to object storage, and the admin gets a signed link. It can so grow to tables that are never copied, and slow or failing it costs no page anything. Trino knows nothing of tenants, therefore a caller names a table, columns and days, and the port writes the SQL around the tenant; there is no way to hand it a query.
- **No name and no email enters the lake.** A person is an HMAC of tenant and user id (`PersonKey`), made before anything is written. The table contracts are `data/lake/*.sql`.
- **Lineage is a help, not a dependency.** A report is given up after 2 s and never fails a run. The Flink jobs report themselves, once, because OpenLineage's Flink listener names an Iceberg table by its S3 path and dbt by its name in Trino: the graph would break in two at bronze.
- **Erasure reaches the files.** A delete in Iceberg hides rows; the old files stay readable until their snapshots expire. So `lake_maintain` ends the history of a table it erased from (it notes the debt on the table before the delete, so a run that dies in between leaves it to the next), and `data/spark/tests/erasure_test.py` opens every file in the bucket to show that nobody is left in one.
- **ClickHouse can be rebuilt from the lake, without its user ids.** The lake does not know them, and under a pseudonym an erasure would not find the row. The lake does know each row's event id, so when it erases a person it deletes those rows from ClickHouse too.
- **An expired snapshot takes a Flink job's place with it.** The job reads from the table's snapshots what it committed last; finding nothing, it would commit its last checkpoint again, from files that are gone, and never start. So `lake_maintain` writes that answer onto an empty snapshot before the old ones go.

## Tracking (user behavior instrumentation)

Two deliberate deviations from the defaults above, both scoped to `features/tracking/`:

1. **Direct to the broker, no outbox.** The outbox guarantees at-least-once delivery of _domain_ events. Behavioral tracking is high-volume and lossy-tolerant; routing every beacon through a MongoDB transaction would double the write load of the hottest endpoint. `TrackingService.ingest()` publishes to `tracking-events` before the request answers: 202 once the broker has the batch, 503 when the publish failed, so the tracker can retry. Duplicates are dropped by the consumer and the table, not at ingest. Domain events still go through the outbox.
2. **REST ingest, RPC reads.** The SDK tracker flushes on `visibilitychange:hidden` / `pagehide` with `navigator.sendBeacon`, which can only POST plain HTTP. Ingest is therefore `POST /api/v1/track` (public, validated, answers 202 once published) and `POST /api/v1/track/secure` (HMAC-signed, see [api-conventions.md](api-conventions.md)); the read surface `TrackingService.GetInsights` is an RPC.

Sink: `TrackingProcessor` batch-inserts into ClickHouse `logs.user_behavior_v2`
and nudges dashboards through the realtime port. Its `TRACKING_EVENT_WRITTEN`
claim skips most redeliveries, and the table deduplicates by `event_id` for the
rest ([architecture.md](architecture.md#clickhouse-deduplication)); a failed push
is logged and does not nack the batch. `PulsarToClickHouseJob` consumes `analytics-events` only, not `tracking-events`. Event names are governed contracts:
[tracking-plan.md](tracking-plan.md).

---

## APIs, realtime and gateway

| Technology | Role                                                                                                                                                                                                                                                                                                                          |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RPC        | Primary API: Protocol Buffers in `proto/` governed by buf, typed contracts for every business call, served by `RpcServer` (`transport/rpc/`) over Connect, gRPC and gRPC-Web on the same port. Public tier on `RPC_PUBLIC_PORT` (50051), admin tier on `RPC_ADMIN_PORT` (50071), internal tier on `RPC_INTERNAL_PORT` (50061) |
| REST       | Gap-fillers only, each with a stated reason (uploads, OAuth redirects, beacons, probes and scrapes, browser session endpoints, …). The full exception list and the rule for new endpoints: [api-conventions.md](api-conventions.md)                                                                                           |
| Connect    | Browsers cannot speak native gRPC, so they use the Connect protocol: plain HTTP/1.1 requests with no trailers, answered by the backend's public and admin RPC listeners directly with no translating proxy. CORS in `transport/rpc/rpc-cors.ts`, client in `@tropis/sdk`                                                      |
| SSE        | Everything the server pushes one way: toasts, the live analytics feed, "this changed". Plain HTTP, so the HTTP guards, proxies and tools apply, and resumable by `Last-Event-ID`, which a WebSocket would need its own protocol for                                                                                           |
| Socket.IO  | Presence only, the one thing that goes both ways. All four ways a screen stays current, and when to use which: [architecture.md](architecture.md#transport-strategy)                                                                                                                                                          |

## Notifications

| Channel     | Technology                                                                           | Behavior                                                                                    |
| ----------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| Email       | `MAIL` port: Nodemailer to SMTP (`SMTP_HOST`, `SMTP_PORT`, …), or `MAIL_ADAPTER=log` | Mailpit traps all mail locally. Welcome email via BullMQ, onboarding follow-up via Temporal |
| SMS         | Stub                                                                                 | `NotificationService.sendSms()` logs the message; no SMS provider client is wired           |
| In-app push | `RealtimePort.publishToUser()` (event stream)                                        | Delivered while the user has the console open                                               |

## Security services

Authentication, tenancy and RBAC:
[architecture.md](architecture.md#authentication-and-authorization) and
[architecture.md](architecture.md#multi-tenancy); the policy is
`apps/backend/policy/authz.rego`. This doc covers only which service does which job.

### Authorization: Rego policy

- **What**: rules in Rego, compiled by OPA to a WebAssembly module the backend evaluates in process. **Use when**: any role, resource, action or ownership decision; a handler names its permission and holds no rule. **Not for**: authentication, which is `foundation/auth/` (JWT + Passport), nor for tenant isolation, which the stores enforce.
- **Where**: the `PolicyPort` (`POLICY`, `infrastructure/policy/policy.port.ts`) with the adapter `infrastructure/policy/adapters/opa-wasm/opa-wasm-policy.adapter.ts`; rules and tests in `apps/backend/policy/`, compiled by `make policy`; asked through `transport/http/authz/authorization.service.ts` on every transport.
- **Why compiled in, not an OPA service**: every authorized call needs a decision, so a service would add a network hop, a credential and an outage to each one. In process a decision has no dependency, and code and policy ship, roll out and roll back as one image. The cost: a policy change is a backend release.
- **Failure rule**: a module that does not load stops boot; an evaluation that cannot answer is `SERVICE_UNAVAILABLE` (503, retryable), never a denial.

### Secrets: Vault

- **What**: secrets manager with KV secrets and dynamic database credentials. **Use when**: any credential, API key or signing secret; never hardcode or commit one.
- **Where**: `SECRETS` port, adapter `infrastructure/secrets/adapters/vault/vault-secrets.adapter.ts` (`SECRETS_ADAPTER=vault`; `env` reads the environment only); behavior: [architecture.md](architecture.md#secrets-vault).
- **Production pairing**: External Secrets Operator (`infra/k8s/components/external-secrets/external-secret.yaml`), see [deployment.md](deployment.md).

### Private keys

- **What**: `KEYS_ADAPTER` says who holds the keys that sign access tokens, protect refresh tokens and check partner signatures: `local` (the backend process; development default) or `native` (the Rust keys service, `services/rust/keys`).
- **Why a service**: isolation, not speed. The operations take microseconds and a network hop costs more; what it buys is that code execution in the backend no longer yields the keys. That is also why it offers narrow operations (a token from typed claims, never arbitrary bytes) and has no method that signs a partner request.
- **One token per caller**: the public role's may sign access tokens, the admin role's may only issue partner keys and open the data keys of the points ledger, so a leak of the admin role's opens no session. A third, held by every role that reads users, opens the keys of user records only.
- **Use `native` when** the backend faces the internet with real accounts. **Stay `local`** in development and tests.
- **Not in the service**: password hashing (argon2id has no key to protect, and sending passwords to one more process only adds a place to leak them) and token verification (public keys, so every process does it itself).
- **Consequence**: signing in and refreshing stop while the service is down; requests with a valid access token keep working, except reads of a user whose key a process has not opened before.

### Personal data in MongoDB

- **What**: a user's name, email and age are encrypted with a key of their own, which `USER_DATA_KEY` wraps; a keyed fingerprint of the email serves lookups and uniqueness ([how it works](api-conventions.md#how-the-encryption-works)).
- **Where**: `foundation/user/repositories/personal-data.cipher.ts`; the rest of the backend sees plain users.
- **Why in the application**: disk encryption of the store protects a stolen disk, not a leaked dump or an account that can read the database. MongoDB's own client-side encryption looks up encrypted fields only in Enterprise and Atlas.
- **Why not Vault Transit**: a call per user read, and sign-in would stop with Vault. A wrapped key is opened once and remembered.
- **Cost**: 10 to 35 microseconds per user read; no sorting or partial match on these fields in MongoDB, and nothing did either.
- **Still readable**: the search index and the profile cache (5 minutes), which exist to search and answer by these fields. Both are derived, hold no history and follow a deletion. User events carry no personal data: a consumer reads the user by id.
- **Reconsider when** the search index leaves the private network, or a contract demands keys held by the customer.

---

## Rust vs TypeScript

The monorepo is proto-first, so services are language-agnostic at the contract
level. **TypeScript is the default for everything**; Rust is the exception for
profiled CPU-bound hot paths, confined to `services/`. The backend is
TypeScript/NestJS.

|               | TypeScript (default)                                                                                                                                                      | Rust (exception)                                                                                                                                             |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Use for       | All business logic, CRUD, orchestration and IO-bound work, where DB, broker and HTTP calls dominate latency. One language, shared types (`@tropis/shared`, `@tropis/sdk`) | A **profiled** CPU-bound hot path: crypto, compression, image or video processing, line-rate parsing; sustained single-digit-ms p99 under load; WASM targets |
| Don't use for | A CPU-bound inner loop that profiling shows dominates a service and cannot be fixed in Node                                                                               | Anything with business rules, evolving schemas or heavy I/O; the toolchain cost buys nothing                                                                 |
| Where         | `apps/backend`, `apps/frontend/*`, `packages/*`                                                                                                                           | `services/rust/keys/`: the reference service, in Rust for memory safety and secret isolation rather than a hot path                                          |

**All must hold before writing Rust:**

1. **Profile first.** A flamegraph or `clinic` profile shows a CPU-bound hot path dominating the service.
2. **Node options are exhausted.** `worker_threads`, a native addon (napi-rs / N-API) or an existing optimized npm package did not solve it. Most npm crypto and compression packages already bind to C or Rust, so a rewrite rarely beats them.
3. The hot path is **isolatable behind a proto contract** with no shared business state.

**Integration path** (no changes to existing services):

1. Define the contract in `proto/<domain>/v1/`; buf lint and breaking checks gate it like any other proto.
2. `make proto` regenerates the TypeScript SDK; the Rust crate compiles the same file in `build.rs`.
3. Expose it over gRPC; existing services gain another peer.
4. Follow `services/rust/keys/`: contract `proto/keys/internal/v1/keys.proto`, standard `grpc.health.v1` probes, JSON logs, compose `keys` profile, membership in the root Cargo workspace (covered by the `rust` CI job). Crate layout: [project-structure.md](project-structure.md).

**Costs (why the bar is high):** another toolchain in CI and on laptops
(alongside Node and Java for Flink), a smaller review pool, duplicated
conventions (logging, health, config), and cross-language test vectors that
must stay in sync
([api-conventions.md](api-conventions.md#request-signing-server-to-server-rest)).

---

## Observability

| Technology        | Role                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenTelemetry SDK | Auto-instruments HTTP/1.1, Express, MongoDB, Redis and PostgreSQL calls (`tracing.ts`); the RPC listener, the broker, jobs and workflows pass the trace on in our own code, which it does not reach; always exports OTLP over HTTP to the standard `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, else `OTEL_EXPORTER_OTLP_ENDPOINT` + `/v1/traces`, default `http://localhost:4318/v1/traces`; exports the last spans after the shutdown drain |
| OTel Collector    | Receives OTLP; traces go to Jaeger, the browsers' logs to Loki, metrics (and the counts it makes of what browsers report) to a Prometheus exporter (`infra/otel/otel-collector.yaml`). Decouples the app from backends                                                                                                                                                                                                                 |
| Jaeger            | Trace UI: which store a request hit and where latency lives                                                                                                                                                                                                                                                                                                                                                                            |
| Loki              | What the browsers of both frontends report locally; every log in a cluster                                                                                                                                                                                                                                                                                                                                                             |
| Prometheus        | Scrapes the backend (`/metrics` on the ops port 9464 of every role), the collector, the Pulsar broker, the lake's exporter and Flink every 15 s; rules in `infra/prometheus/alerts.yml`, `slo.yml` and `alerts-data.yml` (plus `alerts-k8s.yml` in a cluster, `prometheus-k8s.yml`), routed by Alertmanager                                                                                                                            |
| Grafana           | Dashboards provisioned from `infra/grafana/`, with Prometheus, Jaeger, Loki and ClickHouse datasources                                                                                                                                                                                                                                                                                                                                 |
| Pino              | JSON logs in the OTel log data model behind the logger port, one line per record on stdout, so any log shipper can collect them without an agent in the app. Pretty-printed in development unless `LOG_FORMAT=json`. Fields, event names and redaction: [architecture.md](architecture.md#observability)                                                                                                                               |

Per-dependency status comes from `OpsAdminService/GetStack` (the console's
System page) for the process that answers, the admin role in a deployment; see
[Degradation behavior](#degradation-behavior).

---

## Delivery and running costs

- **Argo CD is the only way a release reaches a cluster.** CI builds, tests and commits the pinned manifests to `deploy/<env>`; it holds no credential of the cluster. A `kubectl apply` from CI needed one in GitHub, and nothing put drift back. `kubectl` stays for a local kind cluster, which is thrown away. Kept in Argo's order: migrations first, consumers before publishers; going back turns it round.
- **Approval is before the commit.** The `production` environment's reviewers let the workflow write `deploy/prod`; Argo CD syncs by itself after that. A manual sync in Argo would be a second gate for the same question.
- **The internal role runs no pod until something calls it.** Its image, checks and policies stay tested, and the first caller changes `replicas`.
- **Mutual TLS by cert-manager's files, not a service mesh.** One directory (`MTLS_DIR`) and one CA serve the internal listener and every store. A mesh would do it without code, for a sidecar or a node agent on every pod and one more thing to upgrade; SPIFFE is worth it with many teams' services.
- **A backup counts once it came back.** A weekly job restores the newest one into throwaway databases and an alert says when that has not worked for 8 days. People still try point-in-time recovery each quarter, which a job in the cluster cannot.
- **Cost is read from requests.** OpenCost with stated prices, by component and cost centre; no bill of a cloud is needed, and it says so. Only what nobody waits for scales to zero: Spark does; Trino, the API and the consumers do not ([deployment.md](deployment.md#capacity-and-cost)).

---

## Feature flags

An adapter setting chooses what the system is built on and needs a restart. A
flag turns one feature off while everything runs, in about a minute. Both ways
of saying "off" exist because the first is a design choice and the second an
incident.

- **OpenFeature** is the API in the code (behind `FLAGS`), so where flags live
  can change by replacing its provider.
- **flagd's file format, evaluated in the process.** The file is a mounted
  ConfigMap. A flag server would be one more thing that can be down while every
  request asks it; a SaaS adds a rollout UI and an audience editor, a cost, and
  a vendor in the request path. Revisit when people outside engineering must
  switch flags, or rollouts are weekly.
- **A flag that cannot be read has its default**, which for a kill switch is
  on: a broken switch must not break what it guards.
- **The check is in the service, not at one entry point.** `sign-up` covers the
  form and the first OAuth sign-in because both pass `SignupPolicyService`.
- **Flags are evaluated on the server only.** A browser with a flag client would
  need the file, with every tenant's rules in it, and a second evaluator that can
  disagree with the first. The console is told the few it shows something of and
  that are off for its tenant (`shown` in the catalog, `features_off` of
  `GetCurrentUser`), and hides what would only be refused.
- Every flag has an owner, and one for a rollout a last day, after which a test
  fails (`infrastructure/flags/flags.catalog.ts`). The decision is an event on
  the trace.

## Quick chooser

| I need to…                                   | Use                                                                          |
| -------------------------------------------- | ---------------------------------------------------------------------------- |
| Cache a query result                         | Redis                                                                        |
| Key/value data larger than a Redis node      | Aerospike (`KV_ADAPTER=aerospike`)                                           |
| Store an order and payment atomically        | PostgreSQL                                                                   |
| Store a flexible document or event log       | MongoDB                                                                      |
| Send an email in the background              | BullMQ                                                                       |
| Wait two days, then run the next step        | Temporal                                                                     |
| Keyword search with typos                    | Elasticsearch                                                                |
| "Find similar" by meaning                    | pgvector                                                                     |
| Tell other services something happened       | Outbox to Pulsar                                                             |
| Aggregate millions of events for a dashboard | ClickHouse (fed by a broker consumer; Flink when one consumer is not enough) |
| Store an uploaded file                       | Object storage                                                               |
| Fetch a secret                               | Vault                                                                        |
| Encrypt a field                              | A key per person (`DATA_KEYS`)                                               |
| Decide "can role X do action Y"              | The Rego policy, behind `POLICY`                                             |
| Push an update to an open browser            | The event stream (`REALTIME` port)                                           |
| Call the backend from the browser            | Connect RPC via `@tropis/sdk`, straight to the backend                       |
| Speed up a profiled CPU-bound hot path       | A Rust service in `services/`                                                |

---

## Degradation behavior

What happens to the running app when each dependency is down.
`OpsAdminService/GetStack` (admin role) runs
every probe in `PROBE_KEYS` (`foundation/health/constants/health.probes.ts`) in parallel
and names the adapter behind each; `/readyz` runs only the role's required
probes plus the ones that cost no network round trip (`CHEAP_PROBES`), and
answers 503 `starting` until boot has finished. It returns **503** only when a probe the
role requires (`READINESS_PROBES`) is down; a down optional probe is listed in
`degraded` and the response stays 200, and a disabled capability reports up
with `disabled: true`. The route is rate limited and each probe result is shared by every caller,
`/readyz` included, for 3 s, so polling cannot multiply load on the
dependencies; the SMTP handshake runs at most once per 60 s. Both bodies carry
statuses without probe messages, which can name hosts.
Orchestrator probes use `/livez` and `/readyz` on the ops port, with the same
required/optional rule ([architecture.md](architecture.md#observability)).

| Dependency         | When it is down                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Evidence                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **MongoDB**        | Hard down. System of record: users, auth and outbox all fail.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `documents` probe (`infrastructure/documents/documents.health.ts`)                                                                                                                                                                                                                                                                                                                   |
| **Redis**          | Mixed. Login lockout, the RPC login rate limit, the sign-up rate limits and the HTTP throttlers fail **open**, because a Redis outage must not lock everyone out. The `TokenVerifier` revocation check (in `kv`, Redis by default) fails **closed** with `SERVICE_UNAVAILABLE`, so authenticated REST, RPC and WebSocket calls fail. Password login and token refresh fail, because refresh tokens live in `kv`. Cached reads (user profile, `GetStats`, `GetInsights`) log and fall through to their store. `CreateEvent` is unaffected: nothing after its commit touches Redis. The processors cannot take their dedup claim; that is an infra failure, so each message is retried without spending a redelivery and the subscription pauses until Redis returns. The outbox relay is unaffected: its leases are in MongoDB. BullMQ queues stall and the scheduler cannot enqueue the sweep. Cross-process realtime pushes are lost. | `auth/services/login-lockout.service.ts`, `auth/services/token-verifier.service.ts`, `infrastructure/cache/cache.client.ts`, `user/commands/create-user.command.ts`, `analytics/services/analytics.service.ts`, `user/processors/user.processor.ts`, `analytics/processors/analytics.processor.ts`, `infrastructure/outbox/outbox.relay.ts`, `tracking/services/tracking.service.ts` |
| **PostgreSQL**     | Only the roles that load the vector capability with `VECTOR_ADAPTER=pgvector` (admin, worker) open the pool. The pool connects on first use, so a role boots without it, reports `vector` down and uses it as soon as it answers. While it is down a failed vector upsert or removal fails the user event, which is redelivered, and `ListSimilarUsers` returns an empty list; the rest of the app is unaffected.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `infrastructure/relational/adapters/postgres/postgres-relational.module.ts`, `user-directory/services/user-similarity.service.ts`                                                                                                                                                                                                                                                    |
| **ClickHouse**     | Reads of tracking and analytics answer `SERVICE_UNAVAILABLE`, never an empty chart. An audit, analytics or tracking insert failure throws, the consumer releases its dedup claim and the message waits in place, however long the outage: a dependency that is down spends no redelivery. Only a message that keeps failing while others are handled counts, and is parked on `<topic>-DLQ` after its last redelivery.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `tracking/repositories/tracking.repository.ts`, `analytics/repositories/analytics.repository.ts`, `common/audit/audit.processor.ts`                                                                                                                                                                                                                                                  |
| **Elasticsearch**  | Boot continues with a "search is unavailable" warning; search calls throw to the caller. Index updates in `UserProjectionService` fail the event, which waits and is tried again, as for ClickHouse above. Re-indexable from MongoDB.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `infrastructure/search/adapters/elasticsearch/elasticsearch-search.driver.ts`, `user/processors/user.processor.ts`                                                                                                                                                                                                                                                                   |
| **Pulsar**         | The outbox absorbs it. A broker that is down or unreachable spends no attempts: rows keep their place and the relay backs off until it answers, so an outage of any length only delays events (`OutboxPendingBacklogGrowing` pages meanwhile). A message the broker rejects (a refused schema, too large) is `dead` at once; any other failure of the event itself is retried with backoff up to 5 attempts and then `dead`. That holds back later events of that aggregate until an operator redrives or skips it (`make outbox-redrive` / `make outbox-skip`). Tracking answers `SERVICE_UNAVAILABLE` and the tracker keeps the batch and sends it again. A consumer that cannot subscribe, or whose subscription stops, resubscribes in the background with backoff (1 s doubling to 30 s), and the worker stays unready (the `consumers` probe) until every consumer runs again.                                                   | `infrastructure/outbox/outbox.relay.ts`, `tracking/services/tracking.service.ts`, `user/processors/user.processor.ts`                                                                                                                                                                                                                                                                |
| **Aerospike**      | Only used with `KV_ADAPTER=aerospike`; then it takes the place of Redis in the `kv` row above. The connection is opened only then. The client is optional, so a missing package or server yields no client and the `kv` probe reports `down`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `infrastructure/connections/aerospike/`, `infrastructure/kv/adapters/aerospike/`                                                                                                                                                                                                                                                                                                     |
| **Neo4j**          | Off by default (`GRAPH_ADAPTER=disabled`), and then the membership projection does not subscribe. With `neo4j`, a failed projection write redelivers the `user-events` message on the projection's own subscription, and the console's view of invitations shows an error; the rest of the app is unaffected. Rebuilt from MongoDB when it is lost.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `features/membership-graph/processors/membership-graph.processor.ts`                                                                                                                                                                                                                                                                                                                 |
| **Vault**          | `VAULT_ADDR` unset logs `vault-disabled` and the `secrets` probe reports `disabled`. Configured but unreachable (or without credentials) at boot: in production the process refuses to start, so it never runs on the schema's development defaults; elsewhere it falls back to `.env`. PostgreSQL on Vault's dynamic credentials never falls back to static ones: no new connection opens until Vault answers. A failed AppRole login reports `down` and is retried every 30 s, and a token that cannot be renewed logs in again, so the adapter recovers once Vault is back. Vault requests time out after 5 s.                                                                                                                                                                                                                                                                                                                      | `infrastructure/secrets/adapters/vault/vault-env-loader.ts`, `vault-secrets.adapter.ts`, `infrastructure/relational/adapters/postgres/postgres-relational.module.ts`                                                                                                                                                                                                                 |
| **Object storage** | Boot continues with a "file storage is unavailable" warning; upload and URL calls throw to the caller.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `infrastructure/objects/adapters/s3/s3-objects.adapter.ts`                                                                                                                                                                                                                                                                                                                           |
| **Temporal**       | Unreachable at boot: the app boots, the worker role's Temporal worker retries its start with backoff (5 s doubling to 60 s) and restarts the same way when its run fails, `UserAdminService/ListOnboarding` returns an empty summary with `available: false`, onboarding workflows are not started, and the `workflow` probe fails. The client reconnects on demand, at most once per 10 s with one attempt shared by concurrent callers, so a Temporal that comes back is used without a restart. Lost after a connection: `ListOnboarding` errors, and workflow starts fail with a logged warning and are not retried.                                                                                                                                                                                                                                                                                                               | `infrastructure/workflow/adapters/temporal/temporal-client.holder.ts`, `temporal-worker.service.ts`, `foundation/onboarding/services/onboarding.service.ts`, `user/processors/user.processor.ts`                                                                                                                                                                                     |
| **SMTP**           | `NotificationService.sendEmail()` rejects, so the BullMQ job is retried and then dead-lettered, and the Temporal activity is retried by the engine. A 4xx `AppError` (for example a message without a single bare recipient, `VALIDATION_FAILED`) is permanent: it fails at once (BullMQ `UnrecoverableError`, Temporal non-retryable). The `mail` probe (`transport.verify()`, at most once per 60 s) fails.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `notification/services/notification.service.ts`, `infrastructure/mail/adapters/smtp/smtp-mail.adapter.ts`, `infrastructure/capability/permanent-failure.ts`                                                                                                                                                                                                                          |

## Vendor swap matrix

Each infrastructure choice sits behind a standard protocol or an in-code port;
that decides the cost of swapping vendors.

| Vendor                                                              | Standard interface                                                                                                     | Swap to                                              | Cost of swapping                                                                                                                                                               |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Jaeger (traces)                                                     | **OTLP** via the OTel Collector                                                                                        | Tempo, Zipkin, Datadog, any OTLP sink                | **Config change**: the collector exporter in `infra/otel/`; app untouched                                                                                                      |
| Prometheus (metrics)                                                | **Prometheus exposition format** (`:9464/metrics`)                                                                     | VictoriaMetrics, Mimir, Grafana Cloud, any scraper   | **Config change**: point the scraper at the same endpoint                                                                                                                      |
| SeaweedFS (objects, local only)                                     | **S3 API**                                                                                                             | AWS S3, GCS (S3 mode), Ceph, R2                      | **Env change**: `S3_*` endpoint and keys; same client                                                                                                                          |
| Mailpit (email)                                                     | **SMTP**                                                                                                               | SES, Postmark, any SMTP relay                        | **Env change**: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`                                                                                                             |
| Pulsar (events)                                                     | **`MessagingPort`** (`infrastructure/messaging/`)                                                                      | Kafka (adapter included), any broker with an adapter | **Env change** to Kafka (`MESSAGING_ADAPTER=kafka`); another broker is **one adapter** implementing the port and passing its conformance suite; outbox and consumers unchanged |
| Pino stdout logs                                                    | **JSON lines on stdout**                                                                                               | Loki, ELK, CloudWatch, any log shipper               | **Config change**: ship stdout differently; app untouched                                                                                                                      |
| Vault (secrets)                                                     | **`SecretsPort`** (`infrastructure/secrets/`)                                                                          | AWS / GCP Secret Manager, plain `.env`               | **Env change** to `SECRETS_ADAPTER=env`; in Kubernetes swap the External Secrets `SecretStore`. Dynamic DB credentials need another adapter                                    |
| PostgreSQL / ClickHouse / Elasticsearch / Redis / Aerospike / Neo4j | **Capability ports** (`RELATIONAL`, `VECTOR`, `OLAP`, `SEARCH`, `CACHE`, `KV`, `LOCK`, `RATE_LIMIT`, `DEDUP`, `GRAPH`) | Managed same-engine offerings, or another engine     | **Managed same engine = env change.** A different engine is one adapter passing the capability's conformance suite (`__tests__/*.conformance.ts`); business code unchanged     |
| MongoDB                                                             | Mongoose models in each module's repositories                                                                          | Managed MongoDB offerings                            | **Managed same engine = env change.** Repositories are the documents adapter layer, so a different document engine means rewriting them; a deliberate deep dependency          |

---

## Frontend

Two frontends with different jobs: `helm` is the logged-in console
(client-rendered SPA kept out of search indexes by `public/robots.txt`
`Disallow: /`, and `<Seo … noindex />` on every page; also
wrapped by the mobile and desktop shells)
and `harbor` is the public marketing and content site (Next.js 15 App Router,
ISR/SSR with `robots.ts` and `sitemap.ts`). Why they are split and the quality
bars: [web-quality.md](web-quality.md). Paths below are relative to
`apps/frontend/helm/`.

### shadcn/ui (UI primitives)

A copy-in component library, not an npm dependency. The primitives in
`src/components/ui/` are owned source built on Radix (keyboard, focus and ARIA
for dialogs, menus and selects) and styled with the app's Tailwind v4 tokens:
`src/index.css` exposes shadcn-compatible aliases (`--color-muted-foreground`,
`--color-accent`, …) that point at the existing palette, so there is no second
theme. Toasts stay on the Zustand `toastStore` + `Toasts.tsx`, because they are
wired into the event stream's handlers and mutations and a second toast library
would add a parallel store.

### react-hook-form + zod (forms)

Each form declares a zod schema as the single source of validation truth, the
frontend mirror of the backend DTO validation; react-hook-form handles
registration, submit state and per-field errors without re-rendering the whole
form on each keystroke. `useZodForm` (`src/lib/forms.ts`) wires the resolver;
errors render inline with `aria-invalid` and `aria-describedby`. Reference:
`src/features/auth/components/LoginForm.tsx`.

### react-i18next (i18n)

`src/lib/i18n.ts` bundles English and loads another language
(`src/locales/<language>/common.json`) when it is the one in use: every visitor
downloaded both before, about 6 kB (gzipped) of it for nothing. The first
render waits for that file; if it cannot be loaded, the app speaks English.
The English of the System and Operations pages is in files of their own
(`en/<page>.json`), which come with the page: few people open them.
English is the default and fallback; detection order is localStorage, then
`navigator.languages`, and a `languageChanged` listener keeps the choice of
the language switcher in localStorage. Keys are grouped by feature (`common`,
`nav`, `theme`, `toasts`, `analytics`, `auth`, `users`, `points`, `ops`, `tracking`,
`privacy`, `updates`, `errors`).
Two contracts:

1. The e2e suite selects by visible English text, so strings in `en/common.json` used by the repo-root `e2e/tests/*.spec.ts` change only together with the specs.
2. zod messages are translated by building each schema with `t` (`makeSchema(..., t)`), not a global zod error map, so messages stay next to the schema.

`<html lang>` follows the active language through the same listener.

### Frontend capability map

| Concern           | Solution                                                                                                                                                                                                           | Outgrown when, and what to reach for                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| Client state      | Local `useState`, Zustand, TanStack Query; placement and defaults: [project-structure.md](project-structure.md#state-management)                                                                                   | Interdependent store logic: Zustand slices or middleware before any other state library                               |
| Server cache      | TanStack Query with optimistic updates; defaults: [project-structure.md](project-structure.md#state-management)                                                                                                    | Long lists: `useInfiniteQuery`; realtime-heavy views: invalidate from event stream pushes                             |
| Styling           | Tailwind v4 + `@tropis/design-tokens`, mapped to Tailwind's names in `src/index.css`                                                                                                                               | Tokens are the theme contract; no CSS-in-JS                                                                           |
| Component library | shadcn/ui, owned code in `src/components/ui/` on Radix                                                                                                                                                             | Copy more primitives from shadcn; do not switch to an npm UI kit                                                      |
| Forms             | react-hook-form + zod via `useZodForm`                                                                                                                                                                             | Multi-step wizards: RHF `FormProvider`; shared schemas via `@tropis/shared`                                           |
| i18n              | react-i18next, en (default, bundled) + zh (loaded on use), feature-grouped keys                                                                                                                                    | More than five locales or heavy content: lazy-loaded namespaces; ICU only when plural or gender rules demand it       |
| Theming           | Class-based dark mode (`html.dark`), pre-paint script in `index.html`, `ThemeProvider` (light / dark / system)                                                                                                     | More themes: extend tokens in `src/index.css`, not per-component styles                                               |
| Routing           | React Router 7, route-level `lazy()` code splitting (`src/app/routes.tsx`)                                                                                                                                         | Data-heavy routes: router loaders. File-based routing is not worth a migration while lazy routes cover code splitting |
| Realtime          | `@tropis/sdk/realtime` (event stream over fetch, presence over socket.io-client), wired in `src/lib/realtime.ts` and `src/app/useRealtimeSync.ts`                                                                  | Fan-out growth is a server concern; the client stays as is                                                            |
| Tracking          | `@tropis/sdk` tracker to `POST /api/v1/track` (see [Tracking](#tracking-user-behavior-instrumentation))                                                                                                            | New events are registered in [tracking-plan.md](tracking-plan.md) first                                               |
| PWA / offline     | vite-plugin-pwa `autoUpdate`, precached app shell                                                                                                                                                                  | A real offline-data requirement: TanStack Query persister + Workbox runtime caching                                   |
| a11y              | eslint-plugin-jsx-a11y in CI lint, axe-core in the Playwright suite (`e2e/tests/accessibility.spec.ts`, both themes, WCAG 2.2 AA), skip link, `aria-invalid` / `aria-describedby` form pattern, `<html lang>` sync | -                                                                                                                     |
| Charts            | By how many marks move: recharts (SVG) for the dashboard, up to some thousand points; uPlot (canvas) for what redraws every second (`LiveRateChart`)                                                               | A chart type neither draws                                                                                            |
| Images            | `loading="lazy"`, explicit dimensions and `alt` ([project-structure.md](project-structure.md)); originals from object storage                                                                                      | Images rendered above 32 px: add `srcset`                                                                             |
| Virtualization    | `@tanstack/react-virtual`: the event explorer (`components/VirtualRows.tsx`) and the users table from 60 rows on                                                                                                   | -                                                                                                                     |
| 2D/3D graphics    | WebGL without a library, for the similarity map of up to 2,000 users (`features/users/webglPoints.ts`); a table where there is no WebGL                                                                            | A second scene, or 3D: pixi.js or three.js as an isolated feature                                                     |
| Client shells     | The PWA is the default channel. Capacitor (`capacitor.config.ts`, `android/`, `ios/`) wraps the web build for the app stores; Tauri v2 (`apps/desktop/`) builds desktop installers                                 | Build, signing and distribution: [deployment.md](deployment.md#native-distribution)                                   |

### React Compiler

Both web apps are compiled with it. It caches what a component computed, so a
change at the top does not work through the whole tree, and the code needs no
`useMemo` or `useCallback` for that. helm, one large client tree, gains from it.
harbor gains little: most of its pages are server components, which run once. It
is on there so that both are written by the same rules, for about 1 kB on the
pages with client components.

### Telemetry of the public site: by hand

helm uses the OpenTelemetry browser SDK, in a chunk that loads after the first
render: it traces calls, and its reader is signed in and stays. A visitor of
harbor makes no calls of their own and leaves after a page, so the SDK would weigh
more than what it sends: a page load, three vitals and the odd error. They are
posted as OTLP/JSON with `fetch`, which the same collector takes
(`features/telemetry/report.ts`). Its server uses the SDK for Node. Revisit when the
site traces calls of the browser too.

### Crashes of the native shells: no vendor

A crash is kept on the device and reported by the web app at the next start, as any
other error, over OTLP. A crash SDK (Sentry, Crashlytics) would add symbolicated
native stacks, grouping and release health, for a second place to look, an account
and an SDK in the app that sends data of its own. The shells hold next to no native
code of ours, so there is little to group. Android gives an uncaught exception
whole and a native crash only as its signal; iOS gives both as addresses. Revisit
when a shell gets native code of its own, or signals nobody can explain.

### Channel choice

The PWA is the default channel because one web build covers Android install,
iOS Add to Home Screen and desktop Chrome / Edge install with no store review.
Capacitor is for store presence or native APIs the web platform does not
expose. Tauri is for desktop installers, because its binaries are small
compared with Electron's: it uses the system webview instead of bundling
Chromium. Build steps: [deployment.md](deployment.md#native-distribution).

All shells reuse the same web build; the business logic lives in
`@tropis/sdk` and `src/state/`, so each shell swaps only the container.
