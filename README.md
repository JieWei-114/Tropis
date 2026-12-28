# Tropis

Tropis (τρόπις) — the keel. The foundation every product is built on.

Tropis provides the capabilities a product needs underneath its features —
authentication, users, tenancy, a transactional outbox and event bus,
datastores, background jobs and durable workflows, realtime push,
observability, security fences and CI-enforced layering — as one runnable
pnpm monorepo. A product-analytics slice ships with it as the reference
workload that exercises those capabilities end to end.

![The console's overview: totals of the last day, events per minute and the latest events](apps/frontend/harbor/public/product/overview-en-light.webp)

|                                                                                    |                                                                                          |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| ![Points: one person's balance and every entry behind it](docs/images/points.webp) | ![Operations: the audit log, who did what and how it ended](docs/images/operations.webp) |
| **Points**: a ledger that only grows                                               | **Operations**: who did what, and what failed                                            |

The pictures show the demo data of `pnpm --filter @tropis/helm dev:mock`.

## What is inside

| Part                    | Location                                      | What it is                                                                                                                                                                                   |
| ----------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend                 | `apps/backend/`                               | NestJS — RPC first (Connect), REST for the listed exceptions, SSE and Socket.IO for realtime; runs as public, admin, internal, realtime, worker and scheduler roles                          |
| helm (the console)      | `apps/frontend/helm/`                         | React + Vite SPA, talks to the backend via `@tropis/sdk`                                                                                                                                     |
| Public site             | `apps/frontend/harbor/`                       | Next.js App Router, server-rendered, SEO                                                                                                                                                     |
| Desktop / mobile shells | `apps/desktop/`, helm's `android/` and `ios/` | Tauri and Capacitor wrappers around the console build                                                                                                                                        |
| Contracts               | `proto/`                                      | Protobuf contracts, add-only, gated by `buf breaking`                                                                                                                                        |
| Shared code             | `packages/`                                   | `@tropis/shared` (types, header and event names), `@tropis/contracts-events` and `@tropis/contracts-errors` (what other languages read too), `@tropis/design-tokens`, `@tropis/sdk` (client) |
| Non-Node services       | `services/`                                   | Non-Node code by runtime: `rust/` (gRPC services, e.g. `keys`), `flink/` (stream jobs, e.g. event bus → analytics store)                                                                     |
| Infrastructure          | `infra/`                                      | Docker Compose, Kubernetes, and per-tool configuration                                                                                                                                       |

How the pieces fit together: [docs/architecture.md](docs/architecture.md).

## Quickstart

Prerequisites: Docker, Node.js ≥ 22 (`.nvmrc`), pnpm 10 (`corepack enable`).
Rust, Android Studio and Xcode are only needed for the native services and
shells. Details: [docs/development.md](docs/development.md#setup).

```bash
nvm use       # Node version from .nvmrc
make start    # dependencies, datastores, schema, backend and console, demo data
```

Open http://localhost:5173 and log in with `admin@example.com` /
`Password123!` (tenant `dev`, the console's default). If something fails:
[docs/development.md](docs/development.md#troubleshooting).

Then look at these five things:

1. **An event on its way.** On Overview, under "Send a test event", press "Page
   view". It went through MongoDB, Pulsar and ClickHouse and is on top of
   "Latest events" a second or two later, without a reload.
2. **A week of visits.** Further down, "Who comes, and who signs in": visitors
   per day, and how many of them got as far as signing in.
3. **People who are alike.** On Users, find `Demo User 07` by name
   (Elasticsearch) and press "Similar" (pgvector).
4. **A ledger that forgets nothing.** On Points, choose `Demo User 01` and undo
   the purchase: the points come back, and both entries stay.
5. **What it all runs on.** System shows whether each part is up, what it is
   for and where to open it.

`make help` lists every target. Optional groups of containers (stream
processing, observability, admin UIs, the Rust service) are compose profiles:
[docs/development.md](docs/development.md#compose-profiles).

**Only want to look?** The console runs on a backend inside the page, without
Docker: `pnpm install && pnpm --filter @tropis/helm dev:mock`.

## Documentation

| Doc                                                      | Owns                                                               |
| -------------------------------------------------------- | ------------------------------------------------------------------ |
| [docs/architecture.md](docs/architecture.md)             | What the foundation is and how the pieces fit                      |
| [docs/project-structure.md](docs/project-structure.md)   | Where code goes, layering rules, adding a module, feature docs     |
| [docs/tech-decisions.md](docs/tech-decisions.md)         | Which technology does which job, when not to use it, degradation   |
| [docs/api-conventions.md](docs/api-conventions.md)       | API rules, tiers, signing, errors, versioning, API reference       |
| [docs/development.md](docs/development.md)               | Local setup, commands, ports, env vars, dev tools, troubleshooting |
| [docs/deployment.md](docs/deployment.md)                 | Images, Kubernetes, GitOps, secrets, native distribution           |
| [docs/runbooks.md](docs/runbooks.md)                     | What to do for each alert, turning a feature off                   |
| [docs/testing.md](docs/testing.md)                       | Test pyramid, where tests live, coverage                           |
| [docs/security-checklist.md](docs/security-checklist.md) | Pre-launch security checklist                                      |
| [docs/web-quality.md](docs/web-quality.md)               | SEO, performance, accessibility, PWA                               |
| [docs/tracking-plan.md](docs/tracking-plan.md)           | Tracked event registry and naming                                  |
| [CONTRIBUTING.md](CONTRIBUTING.md)                       | Branches, commits, pull requests, CI, releases                     |
| [AGENTS.md](AGENTS.md)                                   | Rules and verification commands for AI coding agents               |
| [SECURITY.md](SECURITY.md)                               | Reporting a vulnerability                                          |

Every product feature built on the foundation (`apps/backend/src/features/`)
has one entry in [docs/project-structure.md](docs/project-structure.md#feature-documentation):
what it owns, how to remove it, and the coupling removal still touches.

## License

[MIT](LICENSE)
