# ClickHouse analytics query reference

Reference SQL against the tracking table `logs.user_behavior_v2`
(schema: [`0000-tracking-tables.sql`](../../../apps/backend/src/features/tracking/migrations/clickhouse/0000-tracking-tables.sql)). Event names are the
registered tracking names from `packages/shared/src/events/tracking-events.ts`
— see [docs/tracking-plan.md](../../../docs/tracking-plan.md).

`logs.user_behavior_v2` is multi-tenant with `tenant_id` as its leading key
column, so every query filters on `{tenant_id:String}`, set by the
`SET param_tenant_id = '...'` line at the top of each file; edit it to the
tenant under analysis. Tools without query parameters need the literal in
place of `{tenant_id:String}`.

The table deduplicates by `event_id` (ReplacingMergeTree) only when parts
merge, so every query reads it with `FINAL`; a query without it counts a
retried event twice until the merge.

Run any file against the local container (`olap` profile, started by
`make up`):

```bash
docker exec -i tropis_clickhouse clickhouse-client < infra/clickhouse/queries/funnel.sql
```

Or paste into CH-UI (http://localhost:8124, `tools` profile) / Metabase
(http://localhost:3200, `tools` profile).

| File                                               | What it answers                                                                                             |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| [`funnel.sql`](funnel.sql)                         | Conversion funnel `page.view → nav.click → user.login` via `windowFunnel` (30-min window, per anonymous_id) |
| [`retention.sql`](retention.sql)                   | 7-day retention of the cohort active 7 days ago, via `retention()`                                          |
| [`daily-actives.sql`](daily-actives.sql)           | DAU (anonymous + identified), sessions, and event volume per day                                            |
| [`top-paths.sql`](top-paths.sql)                   | Most common ordered page sequences per session                                                              |
| [`experiment-results.sql`](experiment-results.sql) | A/B test conversion rate per variant (`experiment.exposed` joined to a conversion event)                    |

Notes:

- The table is small-scale dev data; none of these need sampling or
  `max_execution_time` guards locally.
- Funnels/retention key on `anonymous_id` so pre-login activity counts;
  switch to `user_id` (filter `user_id != ''`) for signed-in-only analysis.
- `props` is a JSON string — extract fields with `JSONExtractString(props, 'key')`.
