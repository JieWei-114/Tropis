# Testing

## Test pyramid

```
          /  Load  \        k6 against a running stack — on demand
         /   E2E    \       full stack: Jest E2E + Playwright — every CI run
        / Integration\      Testcontainers against real deps — every CI run
       /     Unit     \     mocked deps, fast — every CI run
```

| Level           | Where                                                                                                                                                                                                                                                                                                                                                                              | Deps                                                | Proves                                                                             | Runs                                                                     |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| **Unit**        | `__tests__/` next to the code (`*.spec.ts` in the backend, `*.test.ts(x)` in helm (the console), harbor and the SDK, `*.test.mjs` in shared, the contract packages and design-tokens); Rust in-crate                                                                                                                                                                               | All mocked or in-memory                             | Business logic in services, guards, gateways, processors, components               | `make test`; CI `backend`, `frontend`, `harbor`, `sdk` and `shared` jobs |
| **Integration** | `apps/backend/test/integration/` (`*.integration.spec.ts`) and `apps/backend/test/conformance/` (`*.conformance.spec.ts`, one per capability), with their shared container helpers in `test/support/` (`test/jest-integration.json` runs both; a product feature's suites in `test/integration/features/<feature>/`, the only place under `test/` that may import `src/features/`) | Real datastores and brokers in throwaway containers | Repositories, the outbox, auth, the graph projection, and every capability adapter | `make test-int`; CI `integration` job                                    |
| **E2E**         | `apps/backend/test/app.e2e-spec.ts` (`test/jest-e2e.json`) and Playwright flows in `e2e/tests/` (`@tropis/e2e`)                                                                                                                                                                                                                                                                    | Full compose stack                                  | HTTP, ops-port and RPC surfaces, and user-facing flows in a browser                | `make test-e2e`; CI `e2e` job, and the browser flows again in `kind`     |
| **Load**        | `load/scenarios/` (k6)                                                                                                                                                                                                                                                                                                                                                             | Running stack                                       | Latency and error-rate budgets under concurrency                                   | `make load-test`; not in CI                                              |

Unit test placement follows the rules in [project-structure.md](project-structure.md).

## Manual testing

Automation does not cover exploratory checks, cross-browser quirks (Playwright runs Chromium only by default), offline and PWA behavior, the native shells on real devices, or concurrent edits by several users. Before a release, do a manual pass:

- a smoke run through the main flows;
- boundary cases of the changed inputs;
- the regression scope of the change (the screens and flows it touches);
- one Firefox and WebKit run via `E2E_ALL_BROWSERS=1` (see [Multi-browser](#multi-browser));
- a mobile viewport.

Record what you checked in the PR's **test evidence**, so the reviewer knows what was covered by hand and what was not.

## Unit tests

Where they live:

| Workspace                                                                   | Runner                  | Location                                                                                                                                           |
| --------------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/backend`                                                              | Jest (`ts-jest`)        | `src/**/__tests__/*.spec.ts` (modules, `transport/http/guards`, `infrastructure/*`, `config`); one exception: `src/config/grpc-reflection.spec.ts` |
| `apps/frontend/helm`                                                        | Vitest, jsdom           | `src/**/__tests__/*.test.ts(x)` (Testing Library, setup in `src/setupTests.ts`)                                                                    |
| `apps/frontend/harbor`                                                      | Vitest, jsdom           | `**/__tests__/*.test.ts(x)` (`vitest.config.mts`)                                                                                                  |
| `packages/sdk`                                                              | `tsc --noEmit` + Vitest | `src/**/__tests__/*.test.ts`                                                                                                                       |
| `packages/shared`, `packages/contracts-events`, `packages/contracts-errors` | `tsc` + `node --test`   | `src/**/__tests__/*.test.mjs` (headers, native clients; event envelope and types; error catalog)                                                   |
| `packages/design-tokens`                                                    | `node --test`           | `src/**/__tests__/*.test.mjs` (contrast of every text colour, both themes)                                                                         |
| `services/rust/keys`, `services/rust/contracts-events`                      | `cargo test`            | `#[cfg(test)]` modules in `src/` and `tests/` (run from the repo root, the Cargo workspace)                                                        |

Rules:

- Test **services and utils**: that is where the logic is. Controllers, DTOs and transformers get thin sanity tests.
- Mock everything injected (repositories, queue, Pulsar, Redis, ClickHouse), so unit tests are fast and fail only for the unit's own logic. Build the module with NestJS `Test.createTestingModule` and provide mocks with `useValue`, as in `apps/backend/src/foundation/user/__tests__/user.service.spec.ts`:

```ts
// foundation/feature/__tests__/feature.service.spec.ts
const repo = { findById: jest.fn() };
const module = await Test.createTestingModule({
  providers: [FeatureService, { provide: FeatureRepository, useValue: repo }],
}).compile();
```

- The request-signing HMAC test vector is shared across three suites: the backend guard (`transport/http/guards/__tests__/signature.guard.spec.ts`), the SDK (`packages/sdk/src/signing/__tests__/signing.test.ts`) and the Rust keys service. The rule for changing it: [api-conventions.md](api-conventions.md#request-signing-server-to-server-rest).

## Integration tests

Real infrastructure, isolated per suite. MongoDB and Redis start through Testcontainers modules; every other image (Kafka, Pulsar, Neo4j, Aerospike, PostgreSQL with pgvector, Elasticsearch, ClickHouse, SeaweedFS, Mailpit, Vault, Temporal, Trino) through the small docker-CLI runner in `test/support/containers.ts`, which publishes random `127.0.0.1` ports (a fixed one for a broker that tells its clients its own address) and removes each container on stop and on process exit. Images whose `latest` tag moves under the suite are pinned to an exact version in their spec: `chrislusf/seaweedfs:4.59`, `aerospike/aerospike-server:8.1.2.4` and `axllent/mailpit:v1.31.3`.

```ts
import { MongoDBContainer } from '@testcontainers/mongodb';
const mongo = await new MongoDBContainer('mongo:7').start();
process.env.MONGODB_URI = mongo.getConnectionString();
```

`test:int` and `test:e2e` run Jest with `NODE_OPTIONS=--experimental-vm-modules`; the unit suite (`test`, what CI runs) does not, so a unit test loads modules with `require`, never a dynamic `import()`. The MongoDB driver (7.8 and later) loads its `os` adapter with a dynamic `import()`, which Jest's sandbox refuses without that flag; the driver then sends a handshake without its `driver` metadata, the server rejects it, and every suite that connects to MongoDB hangs until its timeout. Production is unaffected: it runs in plain Node.

Suites:

- `*.integration.spec.ts`: queries, indexes and transactions with the outbox (a domain write and its outbox row commit or roll back together), sign-in, credentials and API keys, the migrations, erasing a user, broker access and mutual TLS, and per feature its stores (`analytics`, `tracking`, `points`, `metrics-export`, `membership-graph`), which unit tests cannot cover honestly.
- One conformance suite per capability adapter (`*.conformance.spec.ts`): cache, dedup, documents, kv (Redis and Aerospike), lock, ratelimit, realtime, messaging (Pulsar and Kafka), graph, jobs, objects, olap, relational (tenant fences under RLS), search, vector, mail, keys, workflow (a Temporal dev server, `temporal server start-dev`; no worker polls the conformance queue, so executions stay running and visibility queries are polled until they catch up) and secrets (a Vault dev server with KV v2). The policy needs no container: its suite runs against the compiled module in the unit tests (`src/infrastructure/policy/__tests__/`), and the rules themselves are tested in Rego (`apps/backend/policy/authz_test.rego`, `make policy`). The outbox has no port and so no shared suite: `outbox.conformance.spec.ts` states its delivery contract directly against MongoDB (every row once, each aggregate in order across concurrent relays, lease takeover after a crashed holder, backoff and DEAD rows holding back only their own aggregate, skip and redrive), and is what a change to the relay is held to.

### Capability conformance

Each capability defines its contract once, as a shared suite in `src/infrastructure/<capability>/__tests__/<capability>.conformance.ts` (`describe<Capability>Port`; for the private keys `describeKeyHolder` in `src/infrastructure/crypto/__tests__/keys.conformance.ts`). `test/conformance/<capability>.conformance.spec.ts` runs it against each real adapter, and where an in-memory fake or local adapter exists (cache, dedup, kv, ratelimit, realtime, search, vector, keys, workflow over an in-memory Temporal client, secrets over the env adapter and an in-memory Vault client) the unit spec next to the suite runs it against that too, so every adapter proves the same behavior and a new adapter is done when the suite passes against it.

The suite needs only Docker. It runs serially (`--runInBand`, `maxWorkers: 1`) with a 240 s per-test timeout. When Docker is not available, `test/support/docker.ts` skips each suite with a warning instead of failing, so a green local run without Docker proves nothing. The keys conformance suite also skips with a warning unless the Rust binary exists (`cargo build -p keys`, `target/debug/keys`); the CI `integration` job builds it first.

## E2E tests

### Jest E2E (backend)

`apps/backend/test/app.e2e-spec.ts` boots the whole `AllModule` (every role) against real infrastructure, with the same `ValidationPipe` and `setGlobalPrefix('api')` as the entry point but not its exception filter or helmet. It starts the ops server and the RPC listeners itself on ephemeral ports, registers tenant `e2e` in the tenant directory (self sign-up on), registers a user in it and grants it admin, then checks:

- HTTP: `GET /api/health` answers, and `GET /api/metrics` is not served on the public port;
- ops port: `/livez`, `/readyz` and Prometheus text on `/metrics`;
- RPC: `grpc.health.v1.Health/Check` reports `SERVING`; `AuthService/Login` returns `UNAUTHENTICATED` for bad or empty credentials and `INVALID_ARGUMENT` without a tenant; `UserService/SignUp` is refused in an unregistered tenant; `UserAdminService/ListUsers` answers `UNIMPLEMENTED` on the public listener, and on the admin one rejects a call without a token and returns a page for the admin, who also reads the stack but not the dead work;
- partner API keys: only an admin issues one, and a signed `POST /api/v1/track/secure` passes once, is refused when replayed, and is refused after the key is revoked.

It needs the `make up` stack running.

### Playwright (browser)

`e2e/tests/` covers helm (the console) end to end:

| Spec                    | Proves                                                                                                                     |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `smoke.spec.ts`         | App loads, navigation and deep links work, unauthenticated users see login                                                 |
| `auth.spec.ts`          | Register, sign in, bad password, client-side validation, unknown user                                                      |
| `session.spec.ts`       | Sign-out across tabs, a renewed token, OAuth links, a member's pages, a panel without an answer, live updates after a loss |
| `privacy.spec.ts`       | Nothing is recorded before consent, nor after it is withdrawn                                                              |
| `accessibility.spec.ts` | axe finds nothing against WCAG 2.2 AA, on every page in both themes                                                        |
| `users.spec.ts`         | Create, search, edit and delete a user through the UI                                                                      |
| `analytics.spec.ts`     | Firing an event updates the live feed and stats                                                                            |
| `quality.spec.ts`       | Every page renders in both themes with no console errors; i18n is applied                                                  |
| `responsive.spec.ts`    | Every page fits and stays usable at every width                                                                            |
| `native-shell.spec.ts`  | Safe-area insets, visible-viewport height and soft-keyboard handling                                                       |

The Playwright config (`e2e/playwright.config.ts`) starts no servers: the backend must be on `http://localhost:3100` and the frontend on `E2E_BASE_URL` (default `http://localhost:5173`, served by `vite preview`). Tests run serially with one worker and one retry, because the flows share backend state; CI notes a test that needed its retry on the pull request. Every test signs in through the UI (`loginAsAdmin` / `login` in `e2e/tests/helpers.ts`): the session is an in-memory access token plus the httpOnly refresh cookie, so it cannot be captured once and replayed into storage.

`make test-e2e` does the whole thing: compose up (the `make up` profiles) and wait until every service is healthy (`up --wait`, at most `COMPOSE_WAIT_TIMEOUT`, 300 s), run the migrations (`migrate`), Jest E2E, build and start the backend, wait for `http://localhost:9464/readyz` (at most 180 s), seed (`admin@example.com` as admin, `operator@example.com` as operator), start the helm preview, run Playwright (20-minute `globalTimeout` in `e2e/playwright.config.ts`), tear everything down. An `EXIT` trap stops the backend, the preview and the stack on every exit, including a failed step or Ctrl-C, and prints the backend log tail on failure. It starts the backend with `RATE_LIMIT_AUTH=$(E2E_RATE_LIMIT_AUTH)` (default 200), the refresh and default limits at `$(E2E_RATE_LIMIT)` (default 1000) and both sign-up limits at `$(E2E_SIGNUP_RATE_LIMIT)` (default 1000; all set in the `Makefile`, and the same in the CI job), because the suite makes many real sign-ins, page loads and sign-ups from one address and the default limits would reject them. When you run Playwright against a backend you started yourself, start it with raised `RATE_LIMIT_AUTH`, `SIGNUP_RATE_LIMIT_IP` and `SIGNUP_RATE_LIMIT_TENANT` for the same reason. The E2E set is the regression suite for whole-system behavior, so it must stay fast enough to run on every PR.

### Multi-browser

Playwright runs **Chromium only** by default so CI stays fast. `E2E_ALL_BROWSERS=1` adds Firefox and WebKit (three times the tests); use it for cross-browser passes, not every PR:

```bash
cd e2e && npx playwright install firefox webkit   # once
cd e2e && E2E_ALL_BROWSERS=1 npx playwright test
```

## Screenshot tests

`make test-visual` opens every helm screen in both themes at 1280 and 390 px and compares it with the picture in `e2e/visual/screens.spec.ts-snapshots/` (CI job `visual`). It catches what no assertion names: a token that changed a colour on another page, a column that slid.

- helm runs on the backend in the page (`dev:mock`), with the clock and the data standing still; nothing else has to be up.
- Every system draws text differently, so the browser runs in Playwright's container (`e2e/visual/run.sh`), here and in CI. Docker is needed.
- After a change that was meant: `make test-visual UPDATE=1`, look at the new pictures, and commit them with the change. CI keeps expected, actual and difference of a failure in the `visual-report` artifact.

## Public site

`make test-site` builds harbor and opens it in a real browser at desktop and phone size, without a backend (`e2e/site/`; CI job `harbor`): every page in both languages, no script the policy blocks, axe, what a page reports about itself, the language link, the poll, and all of it again without JavaScript.

## Load tests

k6 scenarios in `load/scenarios/` (`health.js`, `track-ingest.js`, `login.js`) hold latency and error thresholds on the REST fast paths; a breached threshold makes k6 exit non-zero. `make load-test` runs all three through the `grafana/k6` Docker image against a running stack and refuses to start if `/api/health` is not healthy. `make load-steps` measures instead (`steps.js`): how far one instance goes, and whether everything recorded reached ClickHouse and how fast. Never point them at production. Scenarios, thresholds and options: [`load/README.md`](../load/README.md).

## Coverage

Coverage counts every file that holds logic (command handlers, interceptors, the outbox relay and the consumers as much as services), and leaves out what has none: generated code, DTOs, module wiring, schemas. A floor per folder keeps a well-tested folder from hiding a falling one in the global figure.

| Workspace            | Collected from                                                                                                                                            | Enforced floor                                                                                                                                                                             | Where enforced                                                                                          |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `apps/backend`       | every source file but `gen/`, `dto/`, `*.module.ts`, `*.schema.ts`, `index.ts` and the process entry points (`main.ts`, `tracing.ts`, `env-bootstrap.ts`) | global lines 87%, statements 85%, functions 79%, branches 74%; and a floor per folder (`src/common`, `config`, `features`, `infrastructure`, `foundation`, `kernel`, `roles`, `transport`) | `jest.coverageThreshold` in `apps/backend/package.json`; fails `pnpm test:cov` and the CI `backend` job |
| `apps/frontend/helm` | all sources (v8 provider)                                                                                                                                 | none                                                                                                                                                                                       | Reported only (`pnpm test:coverage` in the CI `frontend` job)                                           |

The backend floor sits just below the measured coverage to catch regressions. Raise it as tests are added; never lower it. SonarCloud reads the backend LCOV report (`apps/backend/coverage/lcov.info`) for its quality gate; see [CONTRIBUTING.md](../CONTRIBUTING.md#sonarcloud).

Check locally with `pnpm --filter @tropis/backend test:cov`.

## Regression and contract rules

1. **Bug fixes start with a reproducing test**, so the fix is proven and the bug cannot return unnoticed. Every bug-fix PR contains a test that fails before the fix and passes after. No repro test, no merge. The bug report template and the PR checklist both require it.
2. **The E2E set is the whole-system regression suite.**
3. **Proto contracts**: the CI `proto` job runs `buf lint` and `buf breaking` (against the pull request's base branch, or the commit before a push), so field removals and renumbering fail the build. It also regenerates the types of the SDK, the backend and `packages/contracts-events` and the partner OpenAPI, and fails if what is committed differs.
4. **What no compiler checks across a boundary has shared samples**, one copy that both ends test against, so the end that did not follow a change fails its own tests: event payloads (`proto/events/v1/testdata`; TypeScript, Java and Rust), REST answers (`testdata/rest/contract.json`; backend and SDK) and request signatures (`testdata/signing/vector.json`; SDK, backend and Rust).

## Commands

```bash
make test        # unit tests in every workspace (pnpm -r test: backend Jest, helm, harbor, SDK, shared)
make test-int    # backend integration suite (Testcontainers, Docker only)
make test-visual # helm screens against their pictures (Docker)
make test-site   # the built public site in a browser
make test-e2e    # full stack: compose up, Jest E2E, Playwright, teardown
make rust-test   # Rust: fmt check, clippy, cargo test
make load-test   # k6 scenarios against a running stack

# Backend (from apps/backend, or with --filter @tropis/backend)
pnpm test        # Jest unit tests
pnpm test:cov    # with coverage and threshold check
pnpm test:watch
pnpm test:int    # integration suite
pnpm test:e2e    # Jest E2E (infrastructure must be running)

# Frontend (from apps/frontend/helm or apps/frontend/harbor)
pnpm test        # Vitest, run once
pnpm test:watch
pnpm test:coverage   # helm only

# Browser E2E (repo root; backend and frontend must be running)
pnpm test:e2e        # Playwright
pnpm test:e2e:ui     # Playwright UI mode
```
