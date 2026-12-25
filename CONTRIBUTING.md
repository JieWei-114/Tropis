# Contributing

## Before your first PR

- Local setup and troubleshooting: [docs/development.md](docs/development.md).
- Where code goes and how it is named: [docs/project-structure.md](docs/project-structure.md).
- How to test and what coverage is enforced: [docs/testing.md](docs/testing.md).
- Every product feature built on the foundation (`apps/backend/src/features/`) has one entry in [docs/project-structure.md#feature-documentation](docs/project-structure.md#feature-documentation) (what it owns, how to remove it); foundation behaviour is documented in the doc that owns the topic under `docs/`.
- Read a feature's entry before changing the feature, and have its contracts (API shapes, events, data it owns) reviewed before implementation, so design problems surface before code is written. Same rules: [docs/project-structure.md#feature-documentation](docs/project-structure.md#feature-documentation).

## Delivery chain

Every change travels the same path, from issue to production:

```
Issue (#123) ──► branch feat/123-… ──► conventional commits ──► PR (squash) ──► master
                                                                                  │
                              release-please accumulates commits ◄───────────────┘
                                        │
                             release PR (version bump + CHANGELOG)
                                        │  merge
                                  tag vX.Y.Z ──► deploy-prod.yml ──► deploy/prod ──► Argo CD
```

### Issues

All work starts as an issue; blank issues are disabled. Pick one of the forms in `.github/ISSUE_TEMPLATE/`:

| Template            | Label         | Use when                                                                                                                                                                                               |
| ------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Bug report**      | `bug`         | Existing behavior is broken. Asks for repro steps, compose profile, browser, Node version and logs, plus a required checkbox for the [repro-test rule](docs/testing.md#regression-and-contract-rules). |
| **Feature request** | `enhancement` | A new capability or improvement: problem, proposed solution, alternatives, affected area (frontend, backend, sdk, infra, docs).                                                                        |
| **User story**      | `story`       | A planned, user-facing unit of value: _As a / I want / So that_, testable acceptance criteria, explicit out-of-scope. Use _feature request_ for unrefined ideas.                                       |

Security vulnerabilities never go in a public issue; see [SECURITY.md](SECURITY.md).

### Branches

Branch from `master` and include the issue number: `<type>/<issue>-<short-topic>`.

```
feat/123-notification-digest    # new feature or story
fix/456-ws-auth-race            # bug fix
docs/789-api-envelope           # documentation only
refactor/… chore/… ci/…         # same pattern for the other commit types
```

### Commits

Write [Conventional Commits](https://www.conventionalcommits.org/):

```
<type>(<scope>): <subject>

<body: why, not what>

Refs: #123        relates to the issue
Closes: #123      closes the issue when the commit lands on master
```

- **Types** (from `@commitlint/config-conventional`): `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
- **Breaking change**: `!` after the type (`feat(auth)!: …`) plus a `BREAKING CHANGE:` footer, and follow the versioning rules in [docs/api-conventions.md](docs/api-conventions.md).
- **Scopes** come from the `scope-enum` rule in `.commitlintrc.json`: the backend's units and capabilities, and the other parts of the repository by name (`helm`, `data`, `infra`, `docs`, …). An unknown scope is a warning, not an error, so cross-cutting commits may omit it. When you add a backend module, add its scope there.

Two husky hooks run on every commit:

| Hook         | Runs                                          | Effect                                                                                                                                                   |
| ------------ | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pre-commit` | `lint-staged` (config in root `package.json`) | ESLint and Prettier on staged backend, helm (the console) and harbor TypeScript; Prettier on staged JSON, Markdown, YAML and CSS. Can reformat or block. |
| `commit-msg` | `commitlint --edit`                           | Checks the message. The hook ends in `\|\| true`, so it never rejects a commit.                                                                          |

Commit messages are not linted in CI, and nothing lints PR titles. What reaches `master` is the squash title of the PR, so that title is the one that must be valid; reviewers check it (see below).

### Pull requests

1. Open the PR against `master`. The template (`.github/pull_request_template.md`) asks for the linked issue (`Closes #123`), what and why, type of change, **test evidence** (commands you ran and their output), and a checklist: conventional PR title, tests (repro test for bug fixes), docs updated, breaking-change rules, no secrets in the diff.
2. CI must be green (see [CI checks](#ci-checks)) and the PR needs at least one approving review (set as branch protection on `master`).
3. One concern per PR; separate refactors from behavior changes, because a mixed diff hides behavior changes from the reviewer.
4. **Squash-merge only** (set as branch protection on `master`). The PR title becomes the commit on `master`, so it must itself be a valid conventional commit: release-please derives the version bump and changelog from it. No workflow lints the title, so the reviewer checks it before squash-merging. One issue, one commit on `master`; the work-in-progress history stays in the PR.

### Releases

`.github/workflows/release-please.yml` keeps two versions (`release-please-config.json`): the repository's, and that of `packages/sdk`, which a consumer outside pins. Until the project [goes live](docs/deployment.md#going-live) it runs only by hand (Actions → Release Please → Run workflow: once to open the release PR, once after its merge to create the tag); from then on it runs on every push to `master`:

- It maintains a **release PR** that accumulates every conventional commit since the last release, bumps the versions (the root `package.json`, and `packages/sdk` when it changed; `fix` → patch, `feat` → minor, `BREAKING CHANGE` → major) and updates the changelogs.
- Nothing ships until a maintainer **merges the release PR**. The merge creates the tag `vX.Y.Z` (`sdk-vX.Y.Z` for the SDK) and a GitHub release.

### Deploy

Every merge to `master` goes to staging and through the end-to-end suite there (`deploy-staging.yml`). The `vX.Y.Z` tag triggers `deploy-prod.yml`, which, once approved, commits the images that passed to `deploy/prod` for Argo CD to roll out: [docs/deployment.md#pipeline](docs/deployment.md#pipeline).

So **merging the release PR is the production deploy button** only when the `RELEASE_PLEASE_TOKEN` secret holds a personal access token or GitHub App token; without it release-please falls back to the default `GITHUB_TOKEN`, whose tag does not start `deploy-prod.yml`, so the tag is pushed by hand instead. Released tags are never deleted or overwritten. Details and setup: [docs/deployment.md#pipeline](docs/deployment.md#pipeline).

### Worked example

1. **Issue**: a _Bug report_ becomes #456 "Presence disconnects after token refresh", label `bug`.
2. **Branch**: `git switch -c fix/456-presence-token-refresh`.
3. **Repro test first**: a failing test in `apps/backend/src/transport/realtime/__tests__/` that proves the disconnect.
4. **Fix and commit**:

   ```
   fix(realtime): reauthenticate socket on token refresh instead of dropping

   The gateway treated a refreshed JWT as a new identity and closed the
   connection. Reuse the session when sub matches.

   Closes: #456
   ```

5. **PR**: template filled with `Closes #456` and the `pnpm --filter @tropis/backend test` output. CI green, one approval, squash-merged as `fix(realtime): reauthenticate socket on token refresh`.
6. **Release PR**: release-please adds the fix under _Bug Fixes_ and bumps the patch version.
7. **Ship**: a maintainer merges the release PR, the tag triggers `deploy-prod.yml` (see [Deploy](#deploy) for the token condition), and the new images roll out.

## Code style

- Prettier and ESLint run on staged files in the `pre-commit` hook, and the CI `format` job runs `prettier --check .` over the whole repo. Do not fight the formatter.
- Naming and layout rules: [docs/project-structure.md](docs/project-structure.md). Module boundaries are enforced by dependency-cruiser (`pnpm lint:arch` in backend, helm and harbor).
- `make lint` lints every workspace.

## Test requirements

- New logic ships with unit tests; see [docs/testing.md](docs/testing.md).
- **Bug fix ⇒ repro test.** Every bug-fix PR includes a test that fails without the fix. No repro test, no merge.
- The backend coverage floor in `apps/backend/package.json` must hold; raise it when you add tests, never lower it.
- Proto changes must pass `buf lint` and `buf breaking`, and the regenerated SDK code (`make proto`) must be committed.

## CI checks

`.github/workflows/ci.yml` runs on pushes and pull requests to `master` and `develop`, and on release tags (`vX.Y.Z`), whose successful run starts `deploy-prod.yml` (a tag builds no image: it ships the ones that passed on staging). The workflow token is read-only (`permissions: contents: read`; `codeql` adds `security-events: write`, and the image jobs (`docker-backend`, `docker`, `image`) add `packages: write`, `id-token: write` and `attestations: write` to publish and attest), a newer push to a pull request cancels its running CI (`concurrency`), and every job has a `timeout-minutes` so a hung step cannot hold a runner for hours. Every action is pinned to a commit SHA with its version in a comment, because a tag can be moved to different code; Dependabot updates the pins. pnpm comes from the root `packageManager` field (`pnpm/action-setup` takes no `version`), the Rust toolchain from `rust-toolchain.toml` (both Cargo workspaces), every cargo command runs with `--locked`, and tools fetched at run time are exact versions (`@lhci/cli`, and cargo-deny and osv-scanner checksum-verified by `.github/scripts/install-audit-tools.sh`). Jobs:

A pull request runs only what its files need: `.github/scripts/changed-areas.sh`
maps each changed path to the parts of CI that read it, and a path it does not
know runs everything. `master` and release tags always run everything. Each part
is a file of its own, called by `ci.yml`, which also holds the jobs that need the
whole system: the images, `kind`, `e2e` and `sonarcloud`. `CI passed` is the one result to
look at: green when everything that had to run passed.

| File               | Jobs                                                            |
| ------------------ | --------------------------------------------------------------- |
| `ci-backend.yml`   | `backend`, `integration`, `policy`                              |
| `ci-contracts.yml` | `proto`, `sdk`, `shared`                                        |
| `ci-helm.yml`      | `frontend`, `visual`, `lighthouse`                              |
| `ci-harbor.yml`    | `harbor`                                                        |
| `ci-rust.yml`      | `rust`, `rust-deny`, `desktop`                                  |
| `ci-flink.yml`     | `flink`, `flink-audit`                                          |
| `ci-infra.yml`     | `infra`                                                         |
| `ci-data.yml`      | `tenants`, `image` (not on release tags)                        |
| `ci-repo.yml`      | `format`, `licenses`, `secrets`, `codeql`; runs on every change |

| Job              | Checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `backend`        | Lint, dependency-cruiser, type check, Jest unit tests with coverage threshold, `pnpm audit --prod` (critical), build                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `integration`    | Backend integration suite (Testcontainers), after building the keys service (`cargo build --locked -p keys`) so its conformance suite runs                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `frontend`       | helm: lint, dependency-cruiser, type check, Vitest with coverage, `pnpm audit --prod` (critical), build, the size budget of a first visit (`scripts/check-bundle-size.mjs`)                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `visual`         | Every helm screen against its committed picture ([testing.md](docs/testing.md#screenshot-tests))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `harbor`         | harbor: lint, dependency-cruiser, type check, Vitest, build, the served pages (`check:served`), browser tests ([testing.md](docs/testing.md#public-site))                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `desktop`        | Tauri shell compile (`tauri build --no-bundle`), its `cargo test` and the tests of its release scripts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `rust`           | Root Cargo workspace (`services/rust/*`): `cargo fmt --check`, clippy with `-D warnings`, `cargo test`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `rust-deny`      | `cargo deny check advisories bans licenses sources` for both Cargo workspaces (root and `apps/desktop/src-tauri`), policy and commented exceptions in each `deny.toml`                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `docker-backend` | Build one backend image per role (public, admin, internal, realtime, worker, scheduler, migrate), Trivy scan (fails on fixable CRITICAL), SPDX SBOMs; on `master`, once `DEPLOY_ENABLED` is set ([Going live](docs/deployment.md#going-live)), push the scanned image as `sha-<commit>` with build-provenance and SBOM attestations                                                                                                                                                                                                                                                                          |
| `docker`         | Build the helm, harbor and keys images, Trivy scan (fails on fixable CRITICAL), SPDX SBOMs; they are published and attested like the backend                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `image`          | Build the data platform's images (`lake-airflow`, `lake-spark`, `lake-superset`, `lake-flink`), check the DAGs and models, start Spark and Superset, Trivy scan, SPDX SBOMs; published and attested like the backend                                                                                                                                                                                                                                                                                                                                                                                         |
| `tenants`        | Trino keeps the tenants apart (`data/trino/access.test.sh`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `licenses`       | Fails when a production dependency of any workspace has a licence that is not on the list in `.github/scripts/check-licenses.mjs`                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `shared`         | `packages/shared` build, tests of `shared`, `contracts-errors`, `contracts-events` and `design-tokens`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `policy`         | Authorization policy in `apps/backend/policy`: `opa check --strict`, `opa test`, and the WebAssembly module rebuilt (`build.sh`, as `make policy`); fails when it differs from the committed one                                                                                                                                                                                                                                                                                                                                                                                                             |
| `infra`          | `kubectl kustomize` of `infra/k8s` and every overlay (dev, local-kind, staging, prod, and prod with every option), of the data platform's, schemas, workload policy, capacity, rollout order, promotion and a restored backup ([deployment.md](docs/deployment.md#what-ci-checks)), `promtool` on `slo.yml`, `alerts.yml`, `alerts-k8s.yml` and `alerts-data.yml` (with tests, but for `alerts.yml`), where alerts are routed, a runbook for every alert, the monitoring charts and collector configs, `promtool check config` on `prometheus.yml` and `prometheus-k8s.yml`, `docker compose config --quiet` |
| `format`         | `prettier --check .`, and that every path, link and anchor in the docs exists (`check-doc-paths.mjs`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `sdk`            | `packages/sdk`: type check, build, test                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `flink`          | `mvn clean verify` (unit and MiniCluster tests, then the shaded jar)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `flink-audit`    | osv-scanner over the runtime-scope CycloneDX SBOM of the Flink job (what the shaded jar ships), exceptions in `services/flink/osv-scanner.toml`                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `kind`           | Deploys the images of this run to a kind cluster (`infra/kind/kind.sh`: migration Job, rollout order, Envoy Gateway), then `smoke.sh`, `seed` and the browser suite through the Gateway                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `e2e`            | Mirrors `make test-e2e`: compose stack (waits until every service is healthy), the migrations (`migrate`), the previous version's Jest E2E on the new schema when a migration changed, Jest E2E, then the built backend (waits for `/readyz`), `seed` (tenant `dev` and its admin), and Playwright (Chromium) against it and the helm preview                                                                                                                                                                                                                                                                |
| `secrets`        | Gitleaks over the full history (an organization-owned repository needs the `GITLEAKS_LICENSE` secret)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `codeql`         | CodeQL `security-and-quality` for JavaScript/TypeScript                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `sonarcloud`     | SonarCloud scan with quality gate wait; skipped when `SONAR_TOKEN` is not set                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `proto`          | `buf lint`, RPC names (`check-rpc-names.mjs`), `buf breaking` (`FILE`) against the pull request's base branch or, on a push, the commit before it, drift check of the generated SDK, backend and event types and of the partner OpenAPI; buf is the version pinned in `packages/sdk`, the same one `make proto` runs                                                                                                                                                                                                                                                                                         |
| `lighthouse`     | Lighthouse CI on the helm build; assertions are warnings (`apps/frontend/helm/.lighthouserc.json`), so it does not block                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

`.github/workflows/audit.yml` runs the dependency audits again every night (03:17 UTC) against the current advisory databases: `pnpm audit --prod` (critical), cargo-deny on both Cargo workspaces and the Flink audit. A failure opens one issue labelled `dependency-audit` (or comments on the open one); the next clean run closes it. An advisory published while nobody pushes therefore still alerts.

## Dependabot

`.github/dependabot.yml` opens update PRs every Monday for: npm (workspace root), Maven (`/services/flink`), GitHub Actions, Cargo (`/`, the root workspace, and `/apps/desktop/src-tauri`) and Docker base images (`/apps/backend`, `/apps/backend/policy`, `/apps/frontend/helm`, `/apps/frontend/harbor`, `/services/rust/keys`, `/services/flink`, `/data/airflow`, `/data/spark`, `/data/superset`), and the Helm charts of the monitoring stack (`/infra/k8s/monitoring`). npm updates are grouped (`@nestjs/*`, `@opentelemetry/*`, lint/format/test tooling, the rest); Maven, Actions and each Cargo workspace come as one PR. Major version bumps are ignored for everything but Actions and these charts, and need a manual, reviewed upgrade. Dependabot PRs go through the same CI and review as any other PR.

For those charts it is not enough: it mistakes another chart for `prometheus` (so that one is ignored) and some chart repositories refuse it. `.github/workflows/chart-versions.yml` therefore asks for each chart by its exact name every Monday, and lists what is old in one issue labelled `chart-update`, closed once nothing is. The same list, now: `infra/k8s/monitoring/outdated.sh`.

## SonarCloud

One-time setup:

1. Sign up at [sonarcloud.io](https://sonarcloud.io) and link the GitHub organization.
2. Create the project and copy its token.
3. Add `SONAR_TOKEN` under repo **Settings → Secrets and variables → Actions**.

The `sonarcloud` job then reads `sonar-project.properties` (sources: `apps/backend/src`, `apps/frontend/helm/src`, `packages/shared/src`, `packages/sdk/src`; generated code, DTOs, schemas and module wiring excluded) and the LCOV reports of the `backend` (Jest) and `frontend` (helm Vitest) jobs, and waits for the quality gate (`sonar.qualitygate.wait=true`). A failed gate fails CI. Without the secret the scan step is skipped.

## Reporting issues

Use GitHub Issues with the templates described in [Issues](#issues). Security issues follow [SECURITY.md](SECURITY.md), never a public issue.
