# Runbooks

What to do when an alert fires. Every rule in `infra/prometheus`
(`alerts.yml`, `slo.yml`, `alerts-k8s.yml`, `alerts-data.yml`) links here through its `runbook_url`, and CI fails when a
rule has no section below (`infra/prometheus/check-runbooks.mjs`).

Each entry: what the alert means, where to look first, how to fix it. The
alert's own description carries the live numbers; this page carries the
steps. Commands assume the production namespace `tropis`; use
`tropis-staging` for staging.

Shared first steps for anything on the backend:

- `kubectl -n tropis get pods -l component=backend` (which role, restarts, readiness).
- `/readyz` on a pod's ops port (9464) names the failing dependency:
  `kubectl -n tropis port-forward pod/<pod> 9464 && curl -s localhost:9464/readyz`.
- Logs in Grafana (Loki): `{k8s_namespace_name="tropis"} | level="error"`; a
  record's `trace_id` opens its trace in Tempo.

## Service levels

What the product promises, measured by `infra/prometheus/slo.yml` over 30
days. The part that may go wrong is the error budget.

| Objective          | Promise                                                                | Error budget |
| ------------------ | ---------------------------------------------------------------------- | ------------ |
| `api-availability` | 99.9 % of API calls do not fail on our side                            | 0.1 %        |
| `api-latency`      | 99 % of API calls answer within 0.5 s                                  | 1 %          |
| `event-freshness`  | 99 % of messages reach their consumer within 30 s                      | 1 %          |
| `console-loading`  | 75 % of page loads show their main content within 2.5 s (LCP)          | 25 %         |
| `console-response` | On 75 % of pages every click and key is answered within 200 ms (INP)   | 25 %         |
| `console-errors`   | 99 % of page loads see no error                                        | 1 %          |
| `site-loading`     | As `console-loading`, for the public site                              | 25 %         |
| `site-response`    | As `console-response`, for the public site                             | 25 %         |
| `site-errors`      | 99 % of the public site's page loads see no error                      | 1 %          |
| `console-live`     | 99 % of the minutes somebody looks at live data it is live             | 1 %          |
| `lake-bronze`      | 99 % of the minutes the lake is less than 5 minutes behind its sources | 1 %          |
| `lake-gold`        | 99 % of the minutes no gold table is older than 75 minutes             | 1 %          |

The `console-` and `site-` objectives are what browsers report (`VITE_OTLP_URL`,
`OTLP_BROWSER_URL`; without it they have no data). A browser that cannot reach the gateway reports nothing, so
an outage shows in the first two rows, not here; that the site answers at all is
asked from outside by the blackbox probe.

The targets are starting values: set them from what users need once there is
real traffic. `slo:burn_rate:1h` and its neighbours in Prometheus show how
fast a budget goes (1 = used up in exactly 30 days).

**When a budget is gone**: releases carry only fixes for what used it up,
until the 30-day window is inside the objective again. That is a rule for
people; the pipeline does not check it.

Critical alerts outside staging go to the `page` receiver, everything else to
the channel (`infra/prometheus/alertmanager.yml`).

### ErrorBudgetBurnFast

**Means**: users notice now: the budget of a month would be gone in days.
**Check**: which objective (`slo`); the threshold alerts firing with it name the role
(HighHttp5xxRate, HighRpcServerErrorRate, ConsumerFailureRateHigh,
CapabilityUnavailable); the last release.
**Fix**: a release that caused it goes back first
([deployment.md](deployment.md#rollback)); the cause is looked for afterwards.

### ErrorBudgetBurnSlow

**Means**: a small, steady failure that will miss the objective by the end of
the month. Nobody needs to get up for it.
**Check**: group the bad events by method or route (`tropis_errors_total` by
`code`; the latency histograms by `route` and `method`): it is usually one. For
the console, Loki keeps each report with its page: `{service_name="tropis-helm"}
| event_name="console.web_vital" | rating!="good"`, by `url_path`; errors have
`error_source` and a stack. For the site: `{service_name="tropis-harbor"}` and
`site.web_vital`.
**Fix**: give it an owner this week.

## Turning a feature off

Not an alert: a feature harms the rest (a flood of sign-ups, an expensive query)
and stopping it is better than waiting for a release. The switches and what users
then see: `apps/backend/src/infrastructure/flags/flags.catalog.ts`.

1. In `infra/k8s/base/backend/flags.json`, set the flag's `defaultVariant` to
   `off`. For one tenant only, leave it `on` and add
   `"targeting": { "if": [{ "in": [{ "var": "tenantId" }, ["<tenant>"]] }, "off"] }`.
2. Commit that to `deploy/prod`; Argo CD applies it (Refresh in its UI skips the
   wait for the next poll). An edit in the cluster itself is undone within
   minutes.
3. Within about a minute each pod logs `flags.flags-changed` with the flag's
   name. `flags.flags-provider-error` instead means the file is not valid; the
   pods keep what they had.
4. Merge the same change to `master`, or the next release (and a rollback, which
   deploys the older release's file) turns the feature on again.

## Availability

### InstanceDown

**Means**: Prometheus cannot scrape one target for 2 minutes. Critical for the
backend and the keys service; for anything else (an exporter, a collector) a
warning: users notice nothing, but its metrics and alerts are missing.
**Check**: `up == 0` in Prometheus names the job and instance; is the pod
running and Ready, and does the NetworkPolicy still admit the `monitoring`
namespace to its port?
**Fix**: restart or fix the pod; if it runs and answers locally, the scrape
path (port, annotation, policy) changed.

### BackendNotScraped

**Means**: no backend pod at all is scraped; every other backend rule is
silent meanwhile.
**Check**: `kubectl -n tropis get deploy -l component=backend`; the pods'
`prometheus.io/*` annotations; Prometheus _Status → Targets_, job `nestjs`.
**Fix**: bring the Deployments back (a failed rollout: [roll back](deployment.md#rollback)),
or restore the annotations or scrape job that was changed.

## Node.js runtime

### HighEventLoopLag

**Means**: a backend process is CPU-bound or blocked; every request on it is
slow.
**Check**: which role and pod (`role` label); its CPU against its limit; a
recent deploy; Tempo for the slowest spans on that pod.
**Fix**: scale out if it is load (HPA at max: see HpaAtMaxReplicas); if one
code path blocks (large JSON, sync crypto), take a CPU profile
(`--cpu-prof` on a copy of the pod) and fix it.

### HeapNearLimit

**Means**: V8 heap near its limit; a heap OOM follows.
**Check**: heap over the last hours: steady growth is a leak, a spike is one
large request or batch.
**Fix**: a leak: heap snapshot of an affected pod, fix, deploy; meanwhile a
rolling restart buys time. A legitimate need: raise the memory limit and
`--max-old-space-size` together.

## HTTP and RPC

### HighHttp5xxRate

**Means**: more than the threshold of HTTP requests fail with 5xx.
**Check**: which routes (`route` label), the `error.code` in the logs, a deploy
in the last hour, the `/readyz` of the pods.
**Fix**: a bad deploy: [roll back](deployment.md#rollback); a down dependency: see
its own alert.

### HighHttpLatencyP95

**Means**: requests are slow at p95.
**Check**: Tempo for slow traces of the worst route: which span holds the
time (a datastore, an outbound call).
**Fix**: the slow dependency first; MongoDB slow queries
(`db.currentOp()`, the profiler), pool exhaustion
(`MONGODB_WAIT_QUEUE_TIMEOUT_MS` errors in the logs).

### HighRpcServerErrorRate

**Means**: RPC calls end with server-side codes (internal, unavailable,
deadline exceeded).
**Check**: `tropis_rpc_server_requests_total` by method and code;
`UNAVAILABLE` with `rpc.load-shed` logs means the in-flight cap
(`RPC_MAX_IN_FLIGHT`) is hit.
**Fix**: as HighHttp5xxRate; for shedding, scale out or find the slow
dependency that holds the slots.

### HighRpcLatencyP95

**Means**: RPC calls are slow at p95.
**Check / Fix**: as HighHttpLatencyP95, by RPC method.

## Security

### AuthFailureSpike

**Means**: many failed authentications per second.
**Check**: break the failed requests down by `error.code` and client in the
logs (`rpc.request-failed`, `http.request-failed`): one address, many
accounts is credential stuffing; one account, many addresses is a targeted
attack; one client version is a stale token loop.
**Fix**: block the source at the gateway; the lockout already limits per
account; for a client loop, ship the client fix.

### RateLimitingHigh

**Means**: a large share of requests answered `RATE_LIMITED`.
**Check**: which methods or routes answer `RATE_LIMITED` (the failed-request
records, `error.code`) and from which clients.
**Fix**: an abusive source: block it at the gateway. Real traffic above the
limit: raise the `RATE_LIMIT_*` value in the ConfigMap and roll out.

### AuditEntryNotStored

**Means**: the outbox (MongoDB) did not take an audit entry. The action itself
went through or was refused as usual; only its record is missing.
**Check**: the logs for `audit.entry-not-stored`: each record holds the whole
entry (`audit.*` fields) and the error.
**Fix**: restore MongoDB. Before the logs expire (30 days), copy the entries
into `logs.audit_log_v2` as an administrator of ClickHouse, with the original
`audit.timestamp` and any `event_id` of their own.

## Jobs, outbox and messaging

The `make` commands below act as an `operator` through `OpsAdminService`, so
run them from a network `admin-rpc.` admits, with the environment's
`OPERATOR_EMAIL`, `OPERATOR_PASSWORD`, `TENANT_ID`, `RPC_URL`, `ADMIN_RPC_URL`
and `HEALTH_URL` set ([development.md](development.md#dead-work)).

### JobsDeadLettered

**Means**: background jobs failed every retry and moved to `dead-letter`.
**Check**: the console's Operations page (as an `operator`) or `make jobs-dlq` (or `pnpm --filter devtools jobs-dlq`) lists them
with `__failReason`; the source queue names the producer.
**Fix**: fix the cause, then send it again there or `make jobs-dlq-replay ID=<id>`. Entries expire
after 14 days.

### JobsNotTaken

**Means**: jobs are due and no worker starts one, for ten minutes.
**Check**: the dashboard's "Jobs Waiting, Active and Delayed": as many active as
the queue's concurrency means its workers are stuck in long jobs; none active
means the queue is paused or the `backend-worker-jobs` pods do not take from it
(their logs, `jobs.worker-error`).
**Fix**: restart the `backend-worker-jobs` pods; a job a stopped worker held is
taken up by another. A job that always runs to its timeout is a bug in it.

### DatabasePoolWait

**Means**: every connection of a role's MongoDB or Postgres pool is busy, so
queries queue before they start.
**Check**: slow queries first (MongoDB's `system.profile`, `pg_stat_activity`, the
"Capability Latency p95" panel): connections that are held long are the usual
cause. Then the traffic of the role.
**Fix**: the slow query; else more replicas, or a larger pool
(`MONGODB_MAX_POOL_SIZE`, `POSTGRES_POOL_MAX`) as far as the database's limit
allows ([deployment.md](deployment.md#capacity-and-cost)).

### CapabilityUnavailable

**Means**: calls to one dependency (Redis, Elasticsearch, ClickHouse, ...)
fail because it cannot be reached, not because of what was asked.
**Check**: the alert's `capability` and `adapter`; the console's System page and
`/readyz` on the ops port show its status; the dashboard's
"Capabilities" row shows which operations fail and since when, and whether
they were slow first. One pod only is its network; every pod is the server.
**Fix**: restore the server. Jobs, consumers and the outbox wait and catch up
by themselves; what reads answer meanwhile is in
[tech-decisions.md](tech-decisions.md).

### OutboxDeadRows

**Means**: domain events that will never be published without an operator.
**Check**: `make outbox-dead` (aggregate, event type, last error).
**Fix**: fix the cause (a topic, a schema), then `make outbox-redrive`; skip
only what must not be delivered (`make outbox-skip`), as that loses the
event for every consumer.

### OutboxFailedBacklogSustained

**Means**: publishes keep failing; the backoff is not winning and later
events of the same aggregates wait behind them.
**Check**: relay logs (`outbox.publish-failed`), the broker's health and the
topic's permissions.
**Fix**: restore the broker or topic; the rows publish by themselves after.

### OutboxPendingBacklogGrowing

**Means**: the relays publish slower than events are written, or not at all
because the broker does not answer.
**Check**: `outbox.relay-broker-down` in the worker's logs and the
`pulsar` target (DatastoreDown); else relay poll duration, broker latency,
worker CPU.
**Fix**: a slow broker first; else more `backend-worker-relay` replicas.

### OutboxRelayStalled

**Means**: no relay polls any more, so nothing is published. A broker that is
down is not this one: the relays go on polling, and
[OutboxPendingBacklogGrowing](#outboxpendingbackloggrowing) and
[DatastoreDown](#datastoredown) fire.
**Check**: are the `backend-worker-relay` pods running; their logs for `outbox.relay-poll-failed` and
`outbox.relay-lease-failed` (both mean MongoDB: the rows and the leases,
`outbox_leases`, are there).
**Fix**: restore the relay or MongoDB; events wait as PENDING
and nothing is lost.

### ConsumerDeadLettering

**Means**: a consumer failed one message on every redelivery and sent it to
the topic's DLQ.
**Check**: consumer logs for that destination; the failing handler and
message id.
**Fix**: fix the handler, then send them again on the console's Operations page
(as an `operator`), or `make messaging-dlq-redrive TOPIC=<topic>
SUB=<subscription>`. Only that subscription gets them.

### ConsumerFailureRateHigh

**Means**: a sink a consumer writes to fails; messages redeliver with backoff.
**Check**: which sink (Elasticsearch, ClickHouse, Redis) from the error code.
**Fix**: restore the sink; redelivery catches up by itself.

### PulsarConsumerBacklogGrowing

**Means**: unacknowledged messages keep growing.
**Check**: the subscription's consumers (`pulsar-admin topics stats`), the
`backend-worker-events` pods, ConsumerFailureRateHigh.
**Fix**: restore or scale the consumers. At the backlog quota producers wait
([deployment.md](deployment.md#data-retention)).

### PulsarDeadLetterBacklog

**Means**: messages wait on a DLQ. Each is there once, with the subscription
that gave it up.
**Check / Fix**: as ConsumerDeadLettering, which names the subscription; so do
the console's Operations page and the worker's logs (`messaging.message-dead-lettered`). It clears when the last
one is redriven. If nothing is listed, an earlier release's subscriptions are
still there: [deployment.md](deployment.md#before-a-rollout), step 17.

### PulsarDeadLetterRateHigh

**Means**: a handler fails broadly, not one poison message.
**Check**: the last deploy and the sink health.
**Fix**: roll back the consumer's release first, then redrive.

## Kubernetes

### BackendRoleNotScraped

**Means**: in one environment, a backend role has no scraped pod.
**Check**: `kubectl -n tropis get deploy backend-<role>` and its pods' Events.
**Fix**: as DeploymentUnavailable.

### DeploymentUnavailable

**Means**: a Deployment that should have replicas has none available, or no pod
of backend-public is ready.
**Check**: `kubectl -n <ns> describe deploy/<name>` (backend-public with the
canary: `rollouts.argoproj.io/backend-public`) and the pods' Events:
image pull errors, a failing readiness probe, a missing Secret key.
**Fix**: [roll back](deployment.md#rollback) the change that caused it, or supply
what is missing.

### PodReadinessFlapping

**Means**: a pod keeps entering and leaving its Service.
**Check**: `/readyz` on its ops port names the dependency that flips.
**Fix**: stabilise that dependency; if the probe times out under load, the
pod is saturated (see HighEventLoopLag).

### ContainerRestarting

**Means**: a container restarts repeatedly.
**Check**: `kubectl describe pod` _Last State_ (OOMKilled, Error, liveness)
and `kubectl logs --previous`.
**Fix**: by the reason: memory (ContainerOOMKilled), a boot failure (the
config message in the previous logs), a liveness probe (the process hung).

### ContainerOOMKilled

**Means**: the kernel killed a container at its memory limit.
**Check / Fix**: as HeapNearLimit for the backend; for others, raise the
limit if the usage is legitimate.

### ContainerMemoryNearLimit

**Means**: a container is above 85% of its memory limit.
**Check / Fix**: as HeapNearLimit; act before ContainerOOMKilled.

### HpaAtMaxReplicas

**Means**: autoscaling has no room left.
**Check**: whether load rose or each pod got slower (latency, CPU per
request).
**Fix**: raise `maxReplicas` in `overlays/<env>/hpa.yaml` if the nodes have
room; otherwise fix the slowness.

## Data platform

Nothing here wakes anybody: the application serves its users without the lake,
as long as Pulsar has room for what the lake has not read
([TrackingBacklogNearQuota](#trackingbacklognearquota)).
Grafana's **Data Platform** has the numbers of every rule below. In a cluster,
`kubectl -n tropis-data` before the commands; on this machine `docker exec` or
the ports in [development.md](development.md#the-lake).

### LakeBehind

**Means**: rows wait between their source and the lake. `tracking_events` comes
by Pulsar, `domain_events` by Debezium and Kafka.
**Check**: `LakeJobStalled` and `CdcNotRunning` name the part if one stands
still. If neither fires, the job runs and is too slow: _Busy_ in the Flink UI.
**Fix**: the part that stands still; for one that is slow, more `parallelism`
(`services/flink/k8s/jobs.yaml`). Nothing is lost while the topic keeps the
events: Kafka for 7 days, Pulsar until they are read or its backlog is full.

### TrackingBacklogNearQuota

**Means**: a subscription of `tracking-events` left more than half of its 20 GB
quota unread. At the end of it the broker holds the producers, and the
application can no longer take tracking events.
**Check**: `pulsar-admin topics stats persistent://<namespace>/tracking-events`:
`msgBacklog` names the subscription. `flink-tracking-lake-<env>` is the lake's.
**Fix**: what stops its reader (`LakeJobStalled`). If the lake is to stay off, or
the topic fills faster than you can mend it, drop the subscription:
`pulsar-admin topics unsubscribe -f -s flink-tracking-lake-production persistent://tropis/prod/tracking-events`.
The job makes a new one when it is back; `lake_backfill` brings the days between.

### GoldStale

**Means**: `lake_models` did not finish: the dashboards show old numbers.
**Check**: Airflow → `lake_models` → the red task's log.
**Fix**: what the log names, then _Clear_ the task.

### LakeRunFailed

**Means**: the last finished run of the schedule in `dag` failed, retries included.
**Check**: its log in Airflow. `lake_reconcile` failing is not a fault of the
run. `compare_with_clickhouse`: the lake and ClickHouse counted a day
differently, and the log has the days (or `TABLE_NOT_FOUND`: `make migrate` has
not run). `bronze_is_private`: an email or a plain user id is in bronze, and the
log has the table, the column and how many.
**Fix**: _Clear_ the task when the cause is gone. For a day ClickHouse lacks,
`lake_rebuild_clickhouse`; for one the lake lacks, `lake_backfill`, which takes it
from ClickHouse, or within 7 days the outbox once more (`CdcNearOplogEnd`), which
has every event and not only the recorded ones. Personal data: correct what let it
in (`Emails` or `OutboxRows` in `services/flink`), then delete the rows from the
bronze and the silver table; silver would not notice by itself.
`lake_maintain` erases the people who asked for it, and has its deadline.

### LakeSmallFiles

**Means**: the night's `lake_maintain` does not join the files checkpoints write.
**Check**: its last run; Spark's memory (`ContainerOOMKilled`).
**Fix**: run it by hand; what it did not reach in one night it does in the next.

### CdcNearOplogEnd

**Means**: Debezium reads slower than MongoDB forgets. Past the end it cannot go on.
**Check**: `CdcNotRunning`; Kafka reachable; a burst of writes in MongoDB.
**Fix**: gain time first, on MongoDB:
`db.adminCommand({ replSetResizeOplog: 1, minRetentionHours: 72 })`. If the place is
lost already, begin anew: on `connectors/outbox`, `PUT stop`, `DELETE offsets`,
`PUT resume`. It reads every row the outbox still has and then goes on; silver drops
what it had already. `lake_reconcile` names the days that lack events after that.

### CdcNotRunning

**Means**: the outbox connector or its task is not `RUNNING`.
**Check**: `curl -s debezium:8083/connectors/outbox/status`: `trace` has the reason.
**Fix**: the reason, then
`curl -X POST 'debezium:8083/connectors/outbox/restart?includeTasks=true'`. It goes on
from where it was.

### LakeSourceUnanswered

**Means**: `source` (trino, debezium, mongodb, airflow) did not answer the
exporter, which has no numbers of it.
**Check**: the log of `lake-metrics` (`event=lake.source-failed`), then that service.
**Fix**: that service, or the network policy or password it was refused by.

### LakeJobStalled

**Means**: a Flink job completes no checkpoint, or is gone.
**Check**: `kubectl get flinkdeployment` (its state and last error), the
job's _Exceptions_ and _Checkpoints_ in the Flink UI.
**Fix**: the exception. The operator starts a failed job again by itself, from its
last checkpoint; on this machine `JOB=<name> services/flink/submit-job.sh` does.
One that was down for more than 3 days may not come back: `lake_maintain` has
removed files its checkpoint names (`FileNotFoundException`). Start it without
its state, `upgradeMode: stateless` for one sync: it goes on where its
subscription or consumer group stands, and silver drops what comes twice.

### LakeNotWatched

**Means**: Prometheus gets no numbers from `lake-metrics` or a Flink pod.
**Check**: the pod, and that the network policy still lets `monitoring` in.
**Fix**: restart it; it keeps nothing.

## Backups

### BackupMissing

**Means**: an environment has had no successful off-site backup for more than 26
hours, or never had one since its CronJob was created.
**Check**: `kubectl -n tropis get jobs -l app=backup`; the logs of the step
that failed (`kubectl -n tropis logs job/<job> --all-containers`); a Job that
never started (`kubectl -n tropis describe cronjob db-backup`).
**Fix**: by step: `mongodump` (the URI, network), `pg-dump` (its account needs
`BYPASSRLS`, [deployment.md](deployment.md#before-a-rollout)), ClickHouse (its
named collection `tropis_backups`), `avatars` (the key that reads the uploads
bucket), `upload` (the `backup-s3` keys, the
bucket policy). Then run one by hand:
`kubectl -n tropis create job --from=cronjob/db-backup db-backup-manual`.

### BackupFailed

**Means**: the last backup failed. The alert ends with the next one that succeeds.
**Check / Fix**: as BackupMissing, before the next night.

### RestoreDrillNotPassed

**Means**: the weekly restore of the latest backup failed, or did not run. The
backups may be useless, and it shows only when they are needed.
**Check**: `tropis_restore_drill_store_success` (which store),
`tropis_restore_drill_backup_timestamp_seconds` (how old the backup is: more
than two days does not pass), then
`kubectl -n tropis logs -l app=restore-drill --all-containers --tail=100`.
**Fix**: an old backup is [BackupMissing](#backupmissing). A dump that cannot be
restored: take one by hand (`kubectl -n tropis create job --from=cronjob/db-backup
backup-now`), and repeat the drill
(`kubectl -n tropis create job --from=cronjob/restore-drill drill-now`).

## Secrets

### SecretsTooOld

**Means**: a secret is older than its limit, or has no date, in the daily check
(`infra/k8s/components/external-secrets/rotation.txt` has the limits).
**Check**: `kubectl -n tropis logs -l app=secret-age` names the keys and their
owners. No pod or no log: `kubectl -n tropis describe externalsecret secret-dates`.
**Fix**: replace the key as in [Rotation](deployment.md#rotation). The alert ends
with the next daily run; `kubectl -n tropis create job --from=cronjob/secret-age
secret-age-now` shows at once whether it will.

## Datastores and platform

### DatastoreNotScraped

**Means**: a datastore or platform job has no target, so nothing watches it.
**Check**: the exporter in the `monitoring` namespace
(`kubectl -n monitoring get pods`), or the target in `prometheus-k8s.yml`.
**Fix**: deploy or repoint the exporter (`infra/k8s/monitoring/install.sh`).

### DatastoreDown

**Means**: a datastore (or its exporter) cannot be scraped.
**Check**: the store itself first (its own console or operator), then the
exporter.
**Fix**: restore the store; the backend recovers on its own (readiness).

### MongoDBUnreachable

**Means**: MongoDB does not answer the exporter.
**Check**: the replica set state (`rs.status()`), the primary, the
provider's status page for a managed cluster.
**Fix**: restore the primary (a stepped-down primary elects a new one in
seconds; a longer outage is the provider's or the operator's). See
[deployment.md](deployment.md#backups-and-disaster-recovery) for a restore.

### PostgresUnreachable

**Means**: the exporter runs but cannot sign in to or reach PostgreSQL. Only
where the environment runs it (similar users, `VECTOR_ADAPTER=pgvector`).
**Check**: the server itself, then the connection string in the Secret
`postgres-exporter` and its user (`pg_monitor`).
**Fix**: restore the server. The events that write vectors wait and are
delivered again.

### ElasticsearchUnreachable

**Means**: the exporter runs but gets no answer from the cluster. Only where the
environment runs it (user search, `SEARCH_ADAPTER=elasticsearch`).
**Check**: `GET _cluster/health`, the disk of the nodes, then the user in the
Secret `elasticsearch-exporter`.
**Fix**: restore the cluster. Events that were waiting are delivered again; if
the index is gone, `make projection-rebuild` builds it from MongoDB.

### RedisUnreachable

**Means**: a Redis does not answer.
**Check**: which role (`redis_role`); its failover (Sentinel or the managed
service).
**Fix**: restore it; for state, sign-ins and queues resume on their own.

### RedisStateMemoryHigh

**Means**: the state Redis is near maxmemory; at the limit it refuses writes.
**Check**: `redis-cli --bigkeys`, `INFO keyspace`: which prefix grew.
**Fix**: raise maxmemory; if one prefix grows without bound, a key without
a TTL is the bug.

### RedisStateEvicting

**Means**: the state Redis evicted keys: revocations, locks or jobs are gone.
**Check**: `CONFIG GET maxmemory-policy` must be `noeviction`.
**Fix**: set `noeviction`; treat the window as one where revoked tokens may
have worked: revoke the affected sessions again if it matters.

### RedisStateNotPersisted

**Means**: the state Redis runs without AOF.
**Fix**: `appendonly yes`, `appendfsync everysec`
([deployment.md](deployment.md#redis)).

### ExternalSecretNotSynced

**Means**: ESO cannot sync a Secret; pods keep the last values.
**Check**: `kubectl -n <ns> describe externalsecret <name>`: usually a
property missing in Vault, or the Vault role.
**Fix**: write the missing property (empty is fine for optional keys).

### EndpointDown

**Means**: a public endpoint fails from outside.
**Check**: DNS, the gateway (`kubectl get gateway,httproute -A`), the TLS
certificate, then the service.
**Fix**: by layer; if only the outside fails, the fault is in front of the
pods.

### CertificateExpiringSoon

**Means**: a TLS certificate expires within 14 days and has not renewed.
**Check**: `kubectl describe certificate -A`, the cert-manager logs (an
ACME challenge that cannot reach the gateway is the usual cause).
**Fix**: fix the challenge path; `cmctl renew <certificate>` forces a retry.

## Clocks

### ClockSkewHigh

**Means**: a node's clock is more than a second off. Request signatures
(±300 s) and token expiry are judged by it.
**Check**: on the node, `chronyc tracking` (or the provider's time sync
status); `node_timex_offset_seconds` across nodes shows whether one node or
all drift (all: the time source itself).
**Fix**: restore time sync on the node; a node far off is cordoned and
replaced rather than stepped while serving.

### ClockNotSynchronised

**Means**: a node has no working time source; its clock drifts from now on.
**Check / Fix**: the NTP daemon and the node's egress to its time source
(UDP 123, or the provider's link-local time service).

## Frontend

### Broken service worker

Not an alert: users report an app that will not load or keeps an old
version after a deploy. A service worker serves the app shell from its
cache; a worker that caches something wrong keeps serving it.

1. Check `sw.js` and `index.html` are served with `Cache-Control: no-cache`
   (`curl -sI https://app.<domain>/sw.js`): without it a browser keeps the
   old worker.
2. Set the repository variable `PWA_SELF_DESTROY` to `true` and release: the
   worker of that build unregisters itself and drops its caches on the next
   visit (`apps/frontend/helm/vite.config.ts`).
3. Once users have loaded it (a day or two), delete the variable and release
   again.

### Stale chunks after a deploy

A tab opened before a deploy asks for code chunks that no longer exist. The
error boundary recognises a chunk-load error and asks the user to reload
(`features/errors/ErrorFallback.tsx`); if users still report blank pages, keep the
previous release's `/assets/` files on the server for a day after each
deploy.
