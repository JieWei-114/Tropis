# Load tests (k6)

Load/performance scenarios for the backend (REST, and with `steps.js` its RPCs),
written for [k6](https://k6.io). Scripts live in `scenarios/`. Where load tests sit in the
test pyramid: [docs/testing.md](../docs/testing.md#load-tests).

> **Never run these against production.** They deliberately hammer the
> ingest endpoint and will pollute analytics data (events named
> `load_test_event`), trip rate limits, and skew autoscaling. Target local
> (`make up` + backend) or a dedicated staging environment only.

## Prerequisites

The stack must be up and the backend healthy:

```bash
make up                       # the containers the backend needs
make dev                      # or: pnpm --filter @tropis/backend start
curl http://localhost:3100/api/health   # must return 200
make seed                     # login.js needs the seeded admin@example.com user
```

## Running

The three checks, in Docker: `make load-test` (the measurement below has a
target of its own, `make load-steps`). It looks at `/api/health` first, then
runs each scenario in a `grafana/k6` container against
`http://host.docker.internal:3100` (`--add-host=host.docker.internal:host-gateway`),
because inside a container `localhost` is the container itself on Docker
Desktop. One scenario the same way:

```bash
docker run --rm -i --add-host=host.docker.internal:host-gateway \
  -e OPS_URL=http://host.docker.internal:9464 grafana/k6:2.4.0 run - < load/scenarios/health.js
```

Or with a local k6 binary (`brew install k6`), which reaches `localhost`
directly:

```bash
k6 run load/scenarios/health.js
```

### Options (env vars, `-e KEY=VAL` for docker / `k6 run -e KEY=VAL`)

| Var                              | Default                                                  | Used by                             |
| -------------------------------- | -------------------------------------------------------- | ----------------------------------- |
| `BASE_URL`                       | `http://localhost:3100`                                  | login.js, track-ingest.js, steps.js |
| `OPS_URL`                        | `http://localhost:9464`                                  | health.js, steps.js                 |
| `LOGIN_EMAIL` / `LOGIN_PASSWORD` | `admin@example.com` / `Password123!` (seed defaults)     | login.js, steps.js                  |
| `BATCH_SIZE`                     | `20` (API max 100)                                       | track-ingest.js                     |
| `TENANT_ID`                      | `dev` (the seeded tenant; must be registered and active) | login.js, track-ingest.js, steps.js |
| `RPC_URL`                        | `http://localhost:50051`                                 | steps.js                            |
| `CALL`                           | `event` (or `read`)                                      | steps.js                            |
| `RATES` / `STEP_S`               | `50,100,200,400` calls a second / `15` seconds each      | steps.js                            |
| `RELAY_OPS_URL`                  | `OPS_URL`                                                | steps.js                            |

## Scenarios

| Script            | Endpoint                                    | Shape                                       | Thresholds                                            |
| ----------------- | ------------------------------------------- | ------------------------------------------- | ----------------------------------------------------- |
| `health.js`       | `GET :9464/readyz`                          | 0→5→0 VUs over 60s                          | p95 < 200ms, errors < 1%                              |
| `track-ingest.js` | `POST /api/v1/track` (public batch ingest)  | 0→50→0 VUs over ~105s                       | p95 < 200ms, > 99% of non-throttled requests accepted |
| `login.js`        | `POST /api/auth/login` + `GET /api/auth/me` | 0→3→0 VUs (endpoint is throttled 10/min/IP) | p95 < 500ms, errors < 1%                              |
| `steps.js`        | an RPC, by `CALL`                           | the rates of `RATES`, one after the other   | none: it [measures](#how-far-one-instance-goes)       |

## How far one instance goes

`steps.js` is not a check but a measurement: it raises the rate step by step and
prints what was answered, how fast, and how many recorded events the outbox relay
has not published yet (`behind`). After `CALL=event` it waits until every event
that was recorded is in ClickHouse (asked through `GetMinutelyStats`, which counts
an event once however often it was delivered), says how long the rest took and how
many a second the consumers wrote, and fails when some are missing after five
minutes. Nobody else may record events meanwhile. The rate limits must be out of the way, and the
roles apart, as they are in production; together in one process they compete for
one core.

```bash
pnpm --filter @tropis/backend build && cd apps/backend
export RATE_LIMIT_DEFAULT=10000000 RATE_LIMIT_TENANT=10000000
node dist/roles/public/main.js &
PORT=3190 OPS_PORT=9490 RPC_PUBLIC_PORT=50190 RPC_INTERNAL_PORT=50191 RPC_ADMIN_PORT=50192 \
  node dist/roles/worker/main.js &
k6 run -e CALL=event -e RATES=100,200,300,400 -e RELAY_OPS_URL=http://localhost:9490 ../../load/scenarios/steps.js
```

In Docker, against a stack that runs already: `make load-steps CALL=event
RATES=50,100`; add `RELAY_OPS_URL=http://host.docker.internal:9490` when the
worker runs apart as above.

What makes a figure worth writing down:

1. **Profile before changing anything.** Start the role with
   `node --cpu-prof` (it writes the profile when the process stops) and open it in
   Chrome DevTools. What looks slow in the code is often not what takes the time, and
   a process that waits for a store is not busy at all: then look at the traces.
2. **Rule out the environment.** Run `CALL=read` at the same rate: it touches the
   stores hardly at all. When that is slow too, the machine is busy, not the code.
   Look at the CPU of the databases and of k6 (`docker stats`, `top`) while it runs;
   with k6 or a database at its limit the run measured that. Close what else runs.
3. **Raise the load in steps**, and find the step at which `p99` or `behind` bends.
   One rate alone says only that it was enough or too much.
4. **Repeat.** Three runs before and three after, taken in turns, with a restart in
   between; compare the middle ones. A difference smaller than that between two runs
   of the same code is none.
5. **Change one thing at a time**, and check that the profile says so too: that what
   was removed is gone from it. A figure that got better for no visible reason is not
   understood yet.

One instance of each role on a laptop that also runs the databases and k6
(December 2026), so compare the figures with each other, not with a server's:

| Call                                               | Asked/s | p50 ms | p99 ms | Behind after 10 s |
| -------------------------------------------------- | ------- | ------ | ------ | ----------------- |
| `read`: a signed-in request that returns who it is | 800     | 1.6    | 6.5    |                   |
| `event`: a transaction, then the relay             | 100     | 18     | 72     | 10                |
|                                                    | 200     | 45     | 138    | 157               |
|                                                    | 300     | 68     | 162    | 1218              |
| `event`, with 8 aggregates relayed at once, not 32 | 200     | 39     | 563    | 1315              |

What was decided from them:

- What every signed-in request does first (token, revocation, tenant, policy, rate
  limit) stays as it is: at 800 a second it is not worth a cache that could be wrong.
- The relay publishes 32 aggregates at once instead of 8, about twice the events
  under load. It waits for the broker and MongoDB more than it computes, so more
  relay pods add to it, and CPU is a poor sign of a relay that falls behind:
  `tropis_outbox_backlog_rows` is the one to watch.
- Analytics events stay in the outbox. Publishing them without it would be cheaper
  and could lose or invent one.

## What the thresholds mean

- `http_req_duration: p(95)<200` — 95% of requests must complete in under
  200ms. Health and track are fast paths (track answers 202 once the broker has
  the batch, and stores nothing itself); login is allowed 500ms because password verification is intentionally
  slow.
- `http_req_failed: rate<0.01` (`health.js`, `login.js`) — fewer than 1% of
  requests may fail (network errors or unexpected HTTP statuses). In
  `login.js`, 429s from the rate limiter are _expected_ responses, tracked in
  a separate `login_throttled` metric instead of counting as failures.
- `checks{kind:accepted}: rate>0.99` (`track-ingest.js`) — the beacon endpoint
  is limited to 600 requests/min per IP and 50 VUs exceed that on purpose, so
  429s are tracked in `throttled_requests` and only the other responses must
  be accepted.

If any threshold is crossed, k6 marks it with a ✗ and **exits non-zero**,
which is what makes these usable as a CI gate.

## Interpreting the output

At the end of a run k6 prints a summary block:

- `http_req_duration` — the latency line that matters. Look at `p(90)`/`p(95)`,
  not `avg` (averages hide tail latency).
- `http_req_failed` — failure rate; should be ~0%.
- `checks` — pass rate of the `check()` assertions in the script (e.g.
  "status is 202", "accepted full batch"). Failing checks with passing
  thresholds usually means wrong responses, not slow ones.
- `iterations` / `http_reqs` — achieved throughput. For track-ingest, multiply
  `http_reqs` by `BATCH_SIZE` for events/run.
- `vus_max` — confirm the ramp actually reached the target VU count.
- `dropped_iterations` (if shown) — the system under test couldn't keep up.

A ✓ next to a threshold means it held for the whole run; ✗ means it was
breached (and the exit code is non-zero).
