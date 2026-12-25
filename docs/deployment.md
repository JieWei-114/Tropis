# Deployment

How the foundation runs beyond a laptop: the container images, local
Kubernetes with `kind`, production Kubernetes (kustomize overlays, ingress,
network policy, autoscaling), GitOps with Argo CD, secrets in production
(Vault), rollback, backups, scaling, and native distribution (PWA, Android,
iOS, desktop).

Local Docker Compose, day-to-day commands and the full env var reference live in
[development.md](development.md). Branching, releases and CI live in
[CONTRIBUTING.md](../CONTRIBUTING.md). The pre-launch security review is
[security-checklist.md](security-checklist.md).

## Environments

Climb one rung at a time. Everything below production is free and local, and is
the safe place to break things.

| Rung                | Tool                                                            | Proves                                             |
| ------------------- | --------------------------------------------------------------- | -------------------------------------------------- |
| 1. Docker Compose   | `make up` + `make dev` ([development.md](development.md))       | The whole pipeline runs end to end                 |
| 2. Local Kubernetes | `kind` + `kubectl` ([Local Kubernetes](#local-kubernetes-kind)) | The manifests deploy and operate the way prod does |
| 3. Staging          | `infra/k8s/overlays/staging`, `deploy-staging.yml`              | A release behaves on a real cluster                |
| 4. Production       | `infra/k8s/overlays/prod`, `deploy-prod.yml` + Argo CD          | Real users, scale, failure survival                |

Production does not have to start with all of it. The same code runs on each
of these, so moving up needs no rewrite:

| Tier                 | What                                                                                                                                                    | Right when                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| One server + Compose | A VM running the Compose datastores and the backend role images, a domain and HTTPS, with [Production configuration](#production-configuration) applied | Solo, validating a product |
| Full GitOps          | Kubernetes + Argo CD + Vault + ESO + managed datastores: what the pipeline here deploys to                                                              | Real users, a team, scale  |

The larger cost of full GitOps is operation, not the bill: certificates,
backups, alerting and on-call.

## Going live

The project is a showcase and is not deployed. Everything on the way to
production is in the repository and checked by CI (the images are built and
scanned, the manifests rendered, the policies and alerts tested), and one
switch keeps it from acting: the repository variable `DEPLOY_ENABLED`
(Settings → Variables → Actions). While it is unset, a push or a release tag
publishes no image and both deploy workflows are skipped, so no domain,
cluster or secret is needed. Release Please is skipped on a push too, and can
be run by hand.

To go live:

1. Work through the [deploy checklist](#deploy-checklist): the real domain in
   place of `yourdomain.com`, the cluster, Vault and its secrets.
2. Set up the `staging` and `production` GitHub environments
   ([Placeholders](#placeholders-to-replace-before-the-first-deploy)).
3. Let Release Please open its release PR: Settings → Actions → General →
   "Allow GitHub Actions to create and approve pull requests" (a run by hand
   before going live needs it too).
4. Set `DEPLOY_ENABLED` to `true`. The next push to `master` goes to staging.

To go back, delete the variable: what runs keeps running, nothing new ships.

## Prerequisites

- Docker, `kubectl` (kustomize is built in: `kubectl apply -k`), access to the target cluster
- Node 22 and pnpm 10 (`corepack enable`; the root `packageManager` field pins the version CI and every image use)
- Local Kubernetes: `kind` (`brew install kind kubernetes-cli`)
- Production cluster add-ons: Envoy Gateway with the `envoy` GatewayClass ([Gateway](#gateway)), cert-manager, External Secrets Operator, Stakater Reloader, KEDA, Argo Rollouts, metrics-server, Argo CD, Kyverno for [signed images](#signed-images), and a Vault reachable from the cluster; most are pinned in [Cluster and add-on upgrades](#cluster-and-add-on-upgrades)

## Images

Every image but the first three `lake-` ones (context `data`) builds from the **repo root**, because its Dockerfile
needs the pnpm workspace or the shared `proto/` directory.

| Image                                   | Dockerfile                                                           | Runtime                                                            | Port(s)           | User                                 | Published by CI                              |
| --------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------ | ----------------- | ------------------------------------ | -------------------------------------------- |
| backend-public                          | `apps/backend/Dockerfile` `--target role --build-arg ROLE=public`    | `node:22-bookworm-slim`, `node dist/role/main.js`                  | 3100, 50051, 9464 | uid 1001 (`appuser`)                 | yes                                          |
| backend-admin                           | `apps/backend/Dockerfile` `--target role --build-arg ROLE=admin`     | `node:22-bookworm-slim`, `node dist/role/main.js`                  | 50071, 9464       | uid 1001 (`appuser`)                 | yes                                          |
| backend-internal                        | `apps/backend/Dockerfile` `--target role --build-arg ROLE=internal`  | `node:22-bookworm-slim`, `node dist/role/main.js`                  | 50061, 9464       | uid 1001 (`appuser`)                 | yes                                          |
| backend-realtime                        | `apps/backend/Dockerfile` `--target role --build-arg ROLE=realtime`  | `node:22-bookworm-slim`, `node dist/role/main.js`                  | 3100, 9464        | uid 1001 (`appuser`)                 | yes                                          |
| backend-worker                          | `apps/backend/Dockerfile` `--target role --build-arg ROLE=worker`    | `node:22-bookworm-slim`, `node dist/role/main.js`                  | 9464              | uid 1001 (`appuser`)                 | yes                                          |
| backend-scheduler                       | `apps/backend/Dockerfile` `--target role --build-arg ROLE=scheduler` | `node:22-bookworm-slim`, `node dist/role/main.js`                  | 9464              | uid 1001 (`appuser`)                 | yes                                          |
| backend-migrate                         | `apps/backend/Dockerfile` `--target role --build-arg ROLE=migrate`   | `node:22-bookworm-slim`, `node dist/role/main.js`, a Job that ends | none              | uid 1001 (`appuser`)                 | yes                                          |
| helm                                    | `apps/frontend/helm/Dockerfile`                                      | `nginx:alpine` serving helm (the console)                          | 8080              | uid 101 (`nginx`), set by Kubernetes | yes                                          |
| harbor                                  | `apps/frontend/harbor/Dockerfile`                                    | `node:22-alpine`, Next.js standalone server                        | 4000              | uid 1001 (`nextjs`)                  | yes                                          |
| keys                                    | `services/rust/keys/Dockerfile`                                      | `gcr.io/distroless/cc-debian12:nonroot`, Rust gRPC binary          | 50052, 9464       | uid 65532 (`nonroot`)                | yes                                          |
| lake-airflow, lake-spark, lake-superset | `data/<name>/Dockerfile` (context `data`)                            | the projects' own images, with what our DAGs need                  | 8080, 15002, 8088 | uid 50000, 185, 1000                 | yes, apart ([Data platform](#data-platform)) |
| lake-flink                              | `services/flink/Dockerfile`                                          | `flink:1.20.6-java17`                                              | 8081, 9249        | uid 9999                             | yes, apart                                   |

The backend's roles and their ports are listed once, in `apps/backend/roles.json`: the bundler, the architecture rules, the CI image matrix, the deploy's rollout and rollback and the image pins all read it, so adding or renaming a role is that file plus its `src/roles/<name>/` directory.

```bash
for r in public admin internal realtime worker scheduler migrate; do
  docker build -f apps/backend/Dockerfile --target role --build-arg ROLE=$r -t tropis/backend-${r}:local .
done
docker build -f apps/frontend/helm/Dockerfile    -t tropis/helm:local .
docker build -f apps/frontend/harbor/Dockerfile  -t tropis/harbor:local .
docker build -f services/rust/keys/Dockerfile         -t tropis/keys:local .
```

### Backend

One Dockerfile, one image per role ([architecture.md](architecture.md#backend-roles)).
`builder` installs the workspace deps for `@tropis/backend...`, builds
`@tropis/shared`, then the backend: `nest build` (tsc, which emits the
decorator metadata Nest DI needs) and `esbuild.config.mjs`, which bundles each
role's entry into `dist/<role>/main.js` with only the code that role's root
module reaches, and lists in `packages.json` the packages it loads, which stay
external. `deps` installs the production dependencies, and `role-deps` removes
those that list does not lead to (`apps/backend/scripts/prune-modules.mjs`), so
the scheduler carries no database clients. `runtime` is a fresh
`node:22-bookworm-slim` with the `@tropis/*` builds and `libyaml` (the aerospike
addon links it) and no package manager; the `role` target adds the packages and
the bundle of the role its `ROLE` build argument names. A package loaded by a
name computed at run time is not in the list: import it by name. The
runtime is Debian (glibc), not Alpine, because `@temporalio/core-bridge` ships
glibc binaries only and the worker would crash at boot on musl. The user is
pinned to the numeric uid 1001 so Kubernetes `runAsNonRoot` can verify it.
Every Node image gets pnpm through corepack from the root `packageManager`
field, so image builds and CI run the same pnpm. The helm image builds
`@tropis/shared` before helm, because `tsc -b` resolves its types from the
build output, which `.dockerignore` keeps out of the context.

The signing image builds on `rust:<version>-slim-bookworm` (`cargo build
--locked`, so it resolves exactly `Cargo.lock`) and runs on
`gcr.io/distroless/cc-debian12:nonroot`: no shell or package manager, the
built-in non-root user, and the same Debian 12 glibc as the builder, so the
binary never needs a newer glibc than the runtime has. Both base images are
pinned by digest; Dependabot bumps tag and digest together. Ports: 50052 gRPC,
9464 `/metrics`.

Ports: 3100 HTTP and 50051 the public RPC tier (public); 3100 the event stream
and the presence socket (realtime); 50071
the admin RPC tier (admin); 50061 the internal RPC tier (internal); 9464 the ops port on every role (`/livez`,
`/readyz`, `/metrics`), which no Service or ingress routes.

```bash
docker run -p 3100:3100 -p 50051:50051 -p 9464:9464 --env-file apps/backend/.env tropis/backend-public:local
```

`apps/backend/.env` points at `localhost`, which inside the container is the
container itself. Override the datastore hosts (for example with
`host.docker.internal` on Docker Desktop) when running the image against the
Compose datastores.

### Frontends: endpoints are set when the container starts

One helm image and one harbor image run in every environment, so production
gets the image staging tested. What differs is two ConfigMaps, `helm-config`
and `harbor-config`: a default for a local cluster in
`infra/k8s/base/{helm,harbor}/config.env`, each environment's own in its
overlay. CI fails when a value names a host that environment's Gateway does not
serve (`check-overlays.mjs`), and a change to one rolls the pods.

| helm (`helm-config`)       | Value                                                                                                                            | Local-dev default        | Required |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | -------- |
| `VITE_API_BASE_URL`        | Bare API origin, **without** `/api` (the SDK appends it), e.g. `https://api.yourdomain.com`                                      | `http://localhost:3100`  | yes      |
| `VITE_WS_URL`              | Origin of the presence socket (Socket.IO), e.g. `https://api.yourdomain.com`                                                     | `http://localhost:3100`  | yes      |
| `VITE_RPC_URL`             | Backend public RPC origin (Connect protocol), e.g. `https://rpc.yourdomain.com`                                                  | `http://localhost:50051` | yes      |
| `VITE_ADMIN_RPC_URL`       | Backend admin RPC origin (Connect protocol), e.g. `https://admin-rpc.yourdomain.com`                                             | `http://localhost:50071` | yes      |
| `VITE_SITE_URL`            | The console's own origin, used for absolute SEO URLs                                                                             | `http://localhost:5173`  | yes      |
| `VITE_TENANT_ID`           | The tenant the console signs in to, sent as `X-Tenant-ID`                                                                        | `dev`                    | yes      |
| `VITE_OTLP_URL`            | Browser telemetry endpoint, e.g. `https://api.yourdomain.com/otlp`; optional, off without it                                     | unset                    | no       |
| `VITE_TRACES_SAMPLE_RATIO` | Share of traces kept                                                                                                             | `1`                      | no       |
| `VITE_TURNSTILE_SITE_KEY`  | Turnstile site key (public) of the sign-up form; set, the CSP also allows `https://challenges.cloudflare.com`                    | empty: no human check    | no       |
| `VITE_OAUTH_PROVIDERS`     | `google`, `github` or `google,github`: the sign-in buttons shown; only providers the backend has credentials for                 | empty: password only     | no       |
| `VITE_TOOL_URLS`           | `name=URL,…`: where the System page opens each tool, e.g. `grafana=https://grafana.yourdomain.com`; a tool not named has no link | empty: no links          | no       |

`apps/frontend/helm/docker/render-config.sh` runs before nginx and writes, from
these variables,

- `/config.js`, which the page loads before the bundle and
  `apps/frontend/helm/src/lib/env.ts` reads. It is never cached by nginx; the
  service worker asks the network first and keeps the last answer for offline;
- the `connect-src` of the Content-Security-Policy in `nginx.conf`, so the
  policy names exactly the endpoints the bundle calls.

A missing or malformed value stops the container with its name in the log. A
page that does not get `/config.js` says so instead of calling localhost. The
build arguments are the same everywhere: `VITE_RELEASE`, the commit, and for the
one release that takes a [broken service worker](runbooks.md#broken-service-worker)
away `PWA_SELF_DESTROY`.
The image build still fails when the hash of the inline theme script is missing
from the policy (`scripts/csp.mjs`).

`vite dev`, the builds that only run tests and the native shells have no
container to do this: they take the same names as Vite env vars when they are
built ([Build-time endpoints](#build-time-endpoints)).

The helm Dockerfile sets no `USER`, so the image starts as root; Kubernetes
runs it as the `nginx` user through `runAsUser: 101` in
`infra/k8s/base/helm/deployment.yaml`.

harbor reads its own when it renders a page (`apps/frontend/harbor/lib/site.ts`):

| Name                                   | What for                                                                                                        | Without it                                         |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `SITE_URL`                             | its own origin                                                                                                  | the server exits at start (dev: localhost:4000)    |
| `CONSOLE_URL`                          | the console it links to                                                                                         | the server exits at start (dev: localhost:5173)    |
| `BACKEND_URL`, `BACKEND_RPC_URL`       | the public role inside the cluster, for `/status` and the poll                                                  | `/status` says "not connected", the poll is closed |
| `TRACK_API_KEY_ID`, `TRACK_API_SECRET` | a partner API key with the scope `tracking:write` (Vault: `HARBOR_TRACK_API_KEY_ID`, `HARBOR_TRACK_API_SECRET`) | the poll is closed                                 |
| `RELEASES_URL`                         | another list of releases than this repository's                                                                 | GitHub's API                                       |
| `OTLP_BROWSER_URL`                     | where its pages send their speed and errors, e.g. `https://yourdomain.com/otlp`; the CSP allows it              | they send nothing                                  |
| `OTEL_EXPORTER_OTLP_ENDPOINT`          | the collector for its server's traces                                                                           | no traces                                          |

`HARBOR_RELEASE` is a build argument: the commit, as `service.version` of its telemetry.

### Tags and registry

CI builds every image, scans it with Trivy and generates its SBOM; on a push
to `master` it pushes that same image (retagged, not rebuilt) to GHCR as
`ghcr.io/<owner>/<repo>/{backend-<role>,helm,harbor,keys}`. One digest then
collects a tag at each step, and nothing is ever rebuilt:

| Tag                | Means                                  | Written by           |
| ------------------ | -------------------------------------- | -------------------- |
| `sha-<commit>`     | Built and scanned on `master`          | `ci.yml`             |
| `staging-<commit>` | Passed the end-to-end suite on staging | `deploy-staging.yml` |
| `v1.2.3`           | Released; what a rollback goes back to | `deploy-prod.yml`    |

The last two are never moved to another digest (`.github/scripts/tag-images.sh`
refuses).
Each pushed digest carries two signed attestations stored in the registry and
the repository: SLSA build provenance and the SPDX SBOM
(`gh attestation verify oci://<image>@<digest> --repo <owner>/<repo>`).
Artifact attestations need a public repository or GitHub Enterprise Cloud.
Nothing pushes `latest`. Paths are lowercased first, because registry paths
must be lowercase and `github.repository` keeps the original case.

The manifests use the placeholder names
`ghcr.io/tropis/{backend-public,backend-admin,backend-internal,backend-realtime,backend-worker,backend-scheduler,backend-migrate,helm,harbor,keys}`;
the overlay `images:` block maps them to the real registry path, so
`infra/k8s/base` does not need editing. The deploy workflows pin every image by
digest (`name@sha256:...`) with `.github/scripts/pin-images.sh` in what they
commit to the branch `deploy/<env>`, so what runs in the cluster is exactly the
image CI scanned and attested, and no tag move can change it. `master` keeps the
placeholder tag. Never delete released images: a rollback pulls its digest again.

Manual build and push:

```bash
for r in public admin internal realtime worker scheduler migrate; do
  docker build -f apps/backend/Dockerfile --target role --build-arg ROLE=$r -t ghcr.io/<owner>/<repo>/backend-$r:v1.2.3 .
  docker push ghcr.io/<owner>/<repo>/backend-$r:v1.2.3
done
```

The keys service runs under the Compose `keys` profile locally. In a cluster
it is the optional `infra/k8s/components/keys` component (two replicas,
`keys-svc:50052`, a PDB and a NetworkPolicy admitting only the four roles that
use it and Prometheus); an overlay that lists it in `components:` also sets
`KEYS_ADAPTER=native` and `KEYS_SERVICE_URL` for the backend. It needs
`components/mtls` in the same list: the two speak [mutual TLS](#mutual-tls), and
in production the backend refuses an `http://` address. `JWT_PUBLIC_KEYS`
must list the public half of its `JWT_PRIVATE_KEY`. CI
builds, scans and publishes its image with the others, and the deploys pin it by
digest.

GHCR packages of a private repository are private, so the cluster needs a pull
secret. The manifests name none; attach one to the namespace's `default`
ServiceAccount, which every pod uses:

```bash
kubectl -n tropis create secret docker-registry ghcr-pull \
  --docker-server=ghcr.io --docker-username=<user> --docker-password=<PAT with read:packages>
kubectl -n tropis patch serviceaccount default -p '{"imagePullSecrets":[{"name":"ghcr-pull"}]}'
```

Pods set `automountServiceAccountToken: false`, which does not affect pull
secrets.

## Local Kubernetes (kind)

`kind` runs a real cluster inside Docker: the same images, manifests, rollout
script, migration Job and Gateway as production, on the Compose datastores.

```bash
make up          # the datastores
make kind        # builds every image, creates the cluster, deploys
make kind-open   # console on http://localhost:8087, site on http://localhost:8089
make kind-down
```

CI does the same with the images it has just built and scanned (`kind` job), on
every pull request and push to `master` that touches what is deployed: deploy, the smoke test production gets, then the browser
suite. What only breaks once the roles run apart breaks there: a missing Secret
key, a route to the wrong role, a network policy that is too strict.

How the pieces meet (`infra/kind/kind.sh`):

- **Datastores**: pods call `host.docker.internal`, as they would call managed
  databases outside the cluster. A small HAProxy on kind's Docker network
  answers to that name and passes each port to its Compose service, so it works
  the same on Linux, where the name does not exist.
- **Way in**: Envoy Gateway with the routes of production
  (`overlays/local-kind/gateway.yaml`), a localhost port per host name.
  `check-overlays.mjs` fails when they differ.
- **Images**: kind has its own store. After changing one role, build its
  `tropis/<name>:local` and run `infra/kind/kind.sh up` again.
- **Your kubeconfig** is left alone. To use `kubectl` or `make k8s`:
  `kind export kubeconfig --name tropis`.

The overlay's `config.env` sets `CORS_ORIGIN=http://localhost:8087`, the
console's origin. The backend applies that one allow-list to REST, realtime and the
public and admin RPC listeners, so the forwarded console's calls pass CORS.

A pod turns Ready once boot has finished (`/readyz` answers 503
`{"status":"starting"}` until then) and every probe its role requires passes
([Probes](#manifest-layout)); the worker's events profile also requires its
consumers to be subscribed (the `consumers` probe). Any other capability that is down is
only listed in `degraded`. `config.env` points SMTP at the Compose Mailpit
(`host.docker.internal:1025`), sets `KEYSPACE_ENV=kind` and selects every adapter explicitly (vector,
search and objects on, graph off), so the local cluster exercises the same
capabilities as `make up`.

`backend-config` is generated with a content-hash suffix, so applying a config
change rolls the backend pods by itself. The overlay's Secret holds the dev
values (`JWT_PRIVATE_KEY`, the Compose Postgres password), public like
the dev overlay's, so it sets `ALLOW_DEV_SECRETS=true`
([Secrets in production](#secrets-in-production)).

To rehearse GitOps locally, after `make kind` install Argo CD into the kind
cluster ([GitOps with Argo CD](#gitops-with-argo-cd)), replace the placeholder
repo URL and apply `infra/argocd/project.yaml` and `infra/argocd/app-dev.yaml`.
It syncs the same overlay from `master` of that repo, with the images
`make kind` loaded.

Cluster views: `make k8s` opens k9s on the `kind-tropis` context and the
`tropis` namespace. `make k8s-ui` opens the Headlamp app (macOS only, it uses
`open -a`), where you pick the `kind-tropis` context yourself. Both install via
Homebrew on first use and exit if the `kind-tropis` context does not exist.

Cleanup: `kind delete cluster --name tropis`.

## Production Kubernetes

### Manifest layout

| Path                                     | Contents                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `infra/k8s/kustomization.yaml`           | Thin wrapper: `kubectl apply -k infra/k8s` builds `overlays/dev`                                                                                                                                                                                                                                                                                                                                                                           |
| `infra/k8s/base/`                        | `tropis` Namespace (Pod Security `restricted`), NetworkPolicies, backend (one Deployment per role, `backend-svc` over public, `backend-admin-svc` over admin, `backend-internal-svc` over internal, `backend-realtime-svc` over realtime, the `backend-migrate` Job, the feature flags, `backend-config` generated from `backend/config.env`, PDBs), helm (Deployment, `helm-svc`, PDB), harbor (Deployment, `harbor-svc`, PDB). No Secret |
| `infra/k8s/components/pod-defaults/`     | What every Deployment shares, written once: security context, no ServiceAccount token; for the backend roles also uid, probes and scrape annotations. Included by the base and by `components/keys`                                                                                                                                                                                                                                        |
| `infra/k8s/components/external-secrets/` | ESO `SecretStore` (Vault, Kubernetes auth) + an `ExternalSecret` per workload, and the Reloader annotations; used by staging and prod ([Secrets in production](#secrets-in-production))                                                                                                                                                                                                                                                    |
| `infra/k8s/components/backup/`           | The nightly off-site backup, the weekly restore drill and their Secrets; used by staging and prod ([Backups](#backups-and-disaster-recovery))                                                                                                                                                                                                                                                                                              |
| `infra/k8s/components/canary/`           | Releases the public API in steps, judged by Prometheus; used by staging and prod ([Canary](#canary))                                                                                                                                                                                                                                                                                                                                       |
| `infra/k8s/components/neo4j/`            | Neo4j for the membership graph, with its volume, policy and `neo4j-secret`; in no overlay until one lists it ([Neo4j](#neo4j))                                                                                                                                                                                                                                                                                                             |
| `infra/k8s/components/mtls/`             | Certificates for both sides of the internal tier and the datastores; optional ([Mutual TLS](#mutual-tls))                                                                                                                                                                                                                                                                                                                                  |
| `infra/k8s/components/keys/`             | The keys service, which holds the private keys instead of the backend (`KEYS_ADAPTER=native`); optional                                                                                                                                                                                                                                                                                                                                    |
| `infra/k8s/components/rollback/`         | Turns the rollout order round; added by the pipeline to the commit that goes back ([Rollback](#rollback))                                                                                                                                                                                                                                                                                                                                  |
| `infra/k8s/overlays/dev/`                | The base plus placeholder Secrets and `ALLOW_DEV_SECRETS=true`, for a dev cluster                                                                                                                                                                                                                                                                                                                                                          |
| `infra/k8s/overlays/local-kind/`         | The dev overlay pointed at the host's Compose datastores and the `:local` images, for local `kind` only                                                                                                                                                                                                                                                                                                                                    |
| `infra/k8s/overlays/prod/`               | HPAs, quota and cost labels, Gateway and routes, image pins, ConfigMap overrides, replica counts, Secrets from Vault                                                                                                                                                                                                                                                                                                                       |
| `infra/k8s/overlays/staging/`            | Same shape as prod, scaled down, namespace `tropis-staging`, its own Vault path                                                                                                                                                                                                                                                                                                                                                            |
| `infra/k8s/cluster/`                     | What a cluster has once, whatever runs in it: the GatewayClass, the internal CA, the image policies                                                                                                                                                                                                                                                                                                                                        |
| `infra/k8s/monitoring/`                  | The observability stack as Helm releases ([Observability](#observability-in-kubernetes))                                                                                                                                                                                                                                                                                                                                                   |

The repo ships no datastore manifests but the optional [Neo4j](#neo4j). MongoDB, PostgreSQL, Redis, ClickHouse,
Pulsar, Elasticsearch, object storage (a managed S3 service), Temporal and
Aerospike run as managed services or are installed separately, and the backend reaches them through its
ConfigMap and Secret.

The authorization policy is part of the backend images: `apps/backend/policy/`
compiled to WebAssembly and evaluated in process
([architecture.md](architecture.md#authentication-and-authorization)). A
release therefore runs the policy its CI tested, and code and policy roll out
and roll back together.

Every Deployment runs as non-root with a read-only root filesystem, drops all
capabilities, uses the `RuntimeDefault` seccomp profile, mounts no
ServiceAccount token (no pod calls the Kubernetes API) and keeps
`revisionHistoryLimit: 10`. The `tropis` Namespace enforces the Pod Security
Admission `restricted` profile (`pod-security.kubernetes.io/enforce`), so the API server rejects a pod that drops any of these, and CI refuses the manifest
before that (`infra/policy/`, below). Every multi-replica Deployment spreads its pods
across zones and nodes (`topologySpreadConstraints`, `ScheduleAnyway`, so a
small cluster still schedules). Base replicas: backend-public 2,
backend-admin 2, backend-internal 0 (nothing calls it yet; the first caller sets 2), backend-realtime 2, the four backend-worker-<profile> 1 each, backend-scheduler 1 (strategy `Recreate`),
helm 2, harbor 2. Backend pods carry `prometheus.io/scrape|port|path`
annotations for the ops port (`9464`, `/metrics`); no Service routes that
port, so Prometheus scrapes the pods directly. Readiness fails only on a
dependency the role requires (`READINESS_PROBES` in
`apps/backend/src/foundation/health/constants/health.probes.ts`); liveness checks only the
process, so a dependency outage never restarts a pod. The ops port opens
before anything else boots, so `/livez` answers at once and the startup probe
on it (every 5 s, up to 180 s) passes early; `/readyz` answers 503
(`starting`) until boot has finished, which waits on connection retries
(MongoDB, PostgreSQL) that can take minutes, and a boot that passes
`BOOT_TIMEOUT_MS` (150 s) exits the process so it is restarted.

Termination is a two-stage drain. backend-public, backend-admin, backend-internal and backend-realtime
sleep 10 s in `preStop` while still serving, so the endpoint removal reaches every
proxy (kube-proxy, the gateway's Envoy, which can take longer than 5 s) before
SIGTERM; then `/readyz` flips, the listeners stop accepting and drain
in-flight calls for at most 10 s (`DRAIN_TIMEOUT_MS`), the modules and
connections close, and the buffered spans are exported last (so the spans of
the drained calls are kept). Their grace is 35 s: `preStop` 10 s + the 20 s
shutdown deadline + 5 s. The workers have no Service and no `preStop`; their
60 s grace covers an in-flight outbox publish (at most 30 s) plus the consumer
and job drains. backend-scheduler has 30 s. Each role also ends itself at a
hard shutdown deadline inside its grace (`SHUTDOWN_TIMEOUT_MS`, default 55 s
on the worker and 20 s elsewhere), so a close that never settles exits with an
error code instead of being killed. helm, harbor and the keys service
sleep 10 s in `preStop` for the same endpoint-removal reason (the keys image
has no shell, so it uses the kubelet's `sleep` action, Kubernetes ≥ 1.30).

No Node container has a CPU limit: CFS throttling stalls the whole event loop,
so every in-flight request waits out the throttle period long before the pod
uses its share. The CPU request reserves capacity and is what the HPAs scale
on; memory keeps a limit, because it is not compressible.

| Workload          | Probes                                                                                     | Requests / limits        |
| ----------------- | ------------------------------------------------------------------------------------------ | ------------------------ |
| backend-public    | startup + liveness `GET /livez`, readiness `GET /readyz` on 9464                           | 100m / 256Mi, — / 512Mi  |
| backend-admin     | same                                                                                       | 50m / 128Mi, — / 512Mi   |
| backend-internal  | same                                                                                       | 50m / 128Mi, — / 512Mi   |
| backend-realtime  | same                                                                                       | 100m / 256Mi, — / 512Mi  |
| backend-worker-\* | same                                                                                       | 100m / 256Mi, — / 1Gi    |
| backend-scheduler | same                                                                                       | 25m / 96Mi, — / 256Mi    |
| helm              | readiness + liveness `GET /` on 8080                                                       | 50m / 64Mi, 200m / 128Mi |
| harbor            | startup (up to 120 s) + liveness `GET /api/livez`, readiness `GET /` (3 s timeout) on 4000 | 100m / 128Mi, — / 256Mi  |

harbor's liveness probe renders nothing (`app/api/livez`): a liveness probe
through SSR would restart every pod at once when renders slow down under
load, while a slow render should only take the pod out of rotation.

### What CI checks

The Infra job renders every overlay and refuses a pull request when

- an object does not match its schema, custom resources included
  (kubeconform);
- a staging or prod workload, the data platform's too, lacks a memory limit, a request, a probe or any
  part of the security context, or its cost labels, runs `:latest`, or a Secret is in git
  (`infra/policy/`, conftest, with its own tests);
- the environment does not fit its quota or its databases' connection limits
  at full scale, prod and staging name the same datastore, or a site is given
  a host its Gateway does not serve, a key read from Vault has no line in
  `rotation.txt`, an image is not one the cluster admits, or the routes of
  `local-kind` are not production's (`infra/k8s/check-overlays.mjs`);
- production with `components/mtls`, `components/keys` and `components/neo4j`
  switched on fails any of the above;
- a part of the data platform waits for something Argo CD applies later, or reads
  where the backend does not publish (`data/k8s/check-prod.mjs`);
- the rollout order is broken, or a deploy or a way back would commit the wrong
  tree (`.github/scripts/rollout.test.sh`, `promote.test.sh`);
- a backup made by the nightly job does not come back
  (`infra/k8s/components/backup/restore-drill.test.sh`), or the age check of the
  secrets misses an old one (`secret-age.test.sh`);
- the monitoring stack does not render, a Prometheus, Alertmanager or collector
  config is invalid, or an alert has no runbook.

The `kind` job then runs the images on a cluster together
([Local Kubernetes](#local-kubernetes-kind)); the data platform's are built,
started and scanned (`ci-data.yml`), and run together only by `make kind-data`.

### Overlays

| Setting              | prod (`overlays/prod`)                                                                                            | staging (`overlays/staging`)                                                                                                                       |
| -------------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Namespace            | `tropis` (from the base)                                                                                          | `tropis-staging` (namespace transformer)                                                                                                           |
| Replicas             | admin 2, internal 0, scheduler 1, harbor 2; public, realtime, worker and helm: HPA                                | admin 1, internal 0, scheduler 1, harbor 2 (base); public, realtime, worker and helm: HPA                                                          |
| HPA                  | backend public 3–10, realtime 2–10, worker 2–4 / 10 / 6 / 4 (relay / events / jobs / workflows), helm 2–6         | backend public 1–2, realtime 1–2, each worker profile 1–2, helm 1–2                                                                                |
| Requests             | base                                                                                                              | backend public and worker 50m/128Mi, helm 25m/32Mi                                                                                                 |
| `LOG_LEVEL`          | `info`                                                                                                            | `info`                                                                                                                                             |
| Trace sampling       | `always_on`; the collector decides what is kept                                                                   | the same                                                                                                                                           |
| Secrets              | ESO from Vault `secret/tropis`                                                                                    | ESO from Vault `secret/tropis-staging`                                                                                                             |
| `KEYSPACE_ENV`       | `production`                                                                                                      | `staging`                                                                                                                                          |
| `TEMPORAL_NAMESPACE` | `tropis-prod`                                                                                                     | `tropis-staging`                                                                                                                                   |
| `SERVICE_VERSION`    | the release tag (set by `deploy-prod.yml`)                                                                        | `sha-<commit>` (set by `deploy-staging.yml`)                                                                                                       |
| `CORS_ORIGIN`        | `https://app.yourdomain.com`                                                                                      | `https://staging.yourdomain.com`                                                                                                                   |
| Quota                | 90 pods, 8 CPU, 20 Gi requested                                                                                   | 40 pods, 3 CPU, 6 Gi requested                                                                                                                     |
| Image pins           | every image                                                                                                       | every image                                                                                                                                        |
| Gateway hosts        | apex + www (harbor), `app.` (helm), `api.` (backend HTTP), `rpc.` (backend RPC), `admin-rpc.` (backend admin RPC) | `site.staging.` (harbor), `staging.` (helm), `api.staging.` (backend HTTP), `rpc.staging.` (backend RPC), `admin-rpc.staging.` (backend admin RPC) |

Both set `NODE_ENV=production` and keep `LOG_LEVEL=info`: handler entries,
state changes and decision branches log at info and on-call triage reads
them, so a noisy line is cut at its call site rather than by raising the
level. Every trace leaves the pods (`OTEL_TRACES_SAMPLER=always_on`); the
collector keeps the failed and the slow ones and 5 % of the rest
(`otel-sampler`, [Observability](#observability-in-kubernetes)). A request whose
trace was not kept has its trace id all the same, so its logs still join up. `KEYSPACE_ENV` differs per environment (the
base sets `dev`) because it prefixes every cache, kv, lock, ratelimit and dedup
key; two environments that share a Redis would otherwise read each other's
keys. The base `CORS_ORIGIN` is the console origin `https://app.yourdomain.com`.

A Deployment an HPA scales carries no `replicas` in the overlays (a JSON patch
removes the base value), so `kubectl apply` never resets the HPA's choice. The
first apply that drops the field scales such a Deployment to 1 until the HPA
acts again; Argo CD ignores `/spec/replicas` on them
([GitOps with Argo CD](#gitops-with-argo-cd)).

**Environments share nothing.** Production has its own MongoDB, Redis, Pulsar,
ClickHouse and Vault path. The key prefix and the Pulsar and Temporal
namespaces that differ per environment are a second line, not a reason to share: a staging job that
fills a shared Redis under `noeviction` stops production's writes.

| Where the data is | local, dev          | staging                      | prod                                |
| ----------------- | ------------------- | ---------------------------- | ----------------------------------- |
| Datastores        | Compose             | its own                      | its own                             |
| Redis             | one instance        | one instance                 | two: state (AOF, replica) and cache |
| Secrets           | placeholders in git | Vault, own path              | Vault, own path                     |
| Data              | seeded              | seeded, never a copy of prod | real                                |
| Alerts            | none                | channel                      | page and channel                    |

Promotion is the pipeline's ([Pipeline](#pipeline)): `master` → staging → a
release tag → prod. `overlays/dev` is what `kubectl apply -k infra/k8s` builds.

Both overlays name every image with the tag `set-by-deploy`, which no
registry has: an overlay applied before its images are pinned fails to pull,
with that tag in the error, instead of running whatever a moving tag points
at. To look at what a release would be, on a copy that is not committed:

```bash
export GITHUB_REPOSITORY=<owner>/<repo>
.github/scripts/resolve-images.sh . sha-<commit> > images.txt   # digests, provenance verified
.github/scripts/pin-images.sh infra/k8s/overlays/staging images.txt
kubectl kustomize infra/k8s/overlays/staging
git checkout infra/k8s/overlays/staging/kustomization.yaml
```

### Placeholders to replace before the first deploy

| File                                         | Replace                                                                                                                                                                                                                                                               |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `infra/k8s/overlays/prod/gateway.yaml`       | `yourdomain.com`, `www.`, `app.`, `api.`, `rpc.`, `admin-rpc.` hostnames (each listener's `hostname`), and the `clientCIDRs` of the `admin-rpc` SecurityPolicy: the office or VPN egress addresses in place of `10.0.0.0/8`; staging: `overlays/staging/gateway.yaml` |
| `infra/k8s/overlays/prod/kustomization.yaml` | `CORS_ORIGIN=https://app.yourdomain.com`, `REDIS_STATE_HOST` and `REDIS_CACHE_HOST` ([Redis](#redis)), `helm-config` (its `VITE_TENANT_ID` too), `harbor-config` and the `cost-center` label                                                                          |
| `infra/k8s/overlays/staging/*.yaml`          | `staging.yourdomain.com`, `site.staging.yourdomain.com`, `api.staging.yourdomain.com`, `rpc.staging.yourdomain.com`, `admin-rpc.staging.yourdomain.com`, `CORS_ORIGIN`, `helm-config`, `harbor-config`, OAuth callback URLs, the `cost-center` label                  |
| `infra/k8s/cluster/*-images.yaml`            | `tropis/tropis`, with the repository's owner and name ([Signed images](#signed-images))                                                                                                                                                                               |
| `infra/k8s/base/backend/config.env`          | Datastore endpoints, `SMTP_HOST`, `SMTP_FROM`, `CORS_ORIGIN`, `OAUTH_TENANT_ID`, `GOOGLE_CALLBACK_URL` / `GITHUB_CALLBACK_URL` ([Production configuration](#production-configuration))                                                                                |
| `infra/k8s/check-overlays.mjs`               | `DATABASE_CONNECTIONS`: how many connections each environment's databases accept ([Capacity and cost](#capacity-and-cost))                                                                                                                                            |
| `infra/k8s/components/external-secrets/`     | Vault address (and `caProvider` for a private CA), Kubernetes-auth role names ([Secrets in production](#secrets-in-production))                                                                                                                                       |
| `infra/argocd/*.yaml`                        | Repo URL `https://github.com/tropis/tropis.git`                                                                                                                                                                                                                       |

`deploy-prod.yml` runs in the GitHub environment `production` (Settings →
Environments). Configure it before the first release:

| Setting                    | Value                                                                                                                                                                                                           |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Required reviewers         | The people who approve a production deploy; the job waits for one of them after CI passes                                                                                                                       |
| Deployment branches        | `master` only: the workflow deploys a tag, but runs from the default branch, and GitHub checks the branch it runs from                                                                                          |
| `ARGOCD_SERVER` variable   | Argo CD's address, `https://…`                                                                                                                                                                                  |
| `ARGOCD_AUTH_TOKEN` secret | The token of the project role `ci`, which may look at an Application and change nothing ([GitOps with Argo CD](#gitops-with-argo-cd)). An environment secret, not a repository one, so no other job can read it |

CI holds no credential of the cluster. What decides what production runs is who
may write the branch `deploy/prod`, so protect it: a ruleset on `deploy/*` that
lets only GitHub Actions push, and nobody delete or force-push.

One variable goes on the repository, for both environments: `DEPLOY_RUNNER`, the
label of a self-hosted runner that reaches Argo CD and the network `admin-rpc.`
admits ([Gateway](#gateway)). GitHub's own runners are outside it, and staging's
specs that sign in as an admin would fail there. The runner needs `git`, `gh`,
`jq`, `yq`, `curl`, `kubectl`, `kustomize` and Docker. Without the variable the jobs run on GitHub's.

#### Staging

`deploy-staging.yml` runs in the environment `staging`:

| Setting                                              | Value                                                                                                              |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Deployment branches                                  | `master` only                                                                                                      |
| `ARGOCD_SERVER` variable, `ARGOCD_AUTH_TOKEN` secret | As above                                                                                                           |
| `E2E_BASE_URL` variable                              | The console on staging, `https://staging.yourdomain.com`                                                           |
| `E2E_ADMIN_EMAIL`, `E2E_ADMIN_PASSWORD` secrets      | An admin of the tenant in staging's `VITE_TENANT_ID`, which has self sign-up on: the suite also registers accounts |

The suite leaves its accounts and events behind; staging holds no real data.

`GITHUB_TOKEN` (automatic) pushes to GHCR from CI and reads it from
the deploy workflows. CI-only secrets such as
`SONAR_TOKEN` are covered in [CONTRIBUTING.md](../CONTRIBUTING.md#sonarcloud).

### Gateway

The way in is Gateway API on Envoy Gateway:
`infra/k8s/overlays/<env>/gateway.yaml` holds a `Gateway` (`public`), one
`HTTPRoute` per host and one for browser telemetry, a redirect of plain HTTP to HTTPS, and Envoy Gateway's
`ClientTrafficPolicy`. It replaced the ingress-nginx Ingress: ingress-nginx
was retired upstream in March 2026 and gets no security fixes.

| Host                                   | Route          | Service                                                                               | Port  | Request timeout                  |
| -------------------------------------- | -------------- | ------------------------------------------------------------------------------------- | ----- | -------------------------------- |
| `yourdomain.com`, `www.yourdomain.com` | `site`         | `harbor-svc`                                                                          | 80    | Envoy's 15 s; `/api/live` 3600 s |
| `app.yourdomain.com`                   | `app`          | `helm-svc`                                                                            | 80    | Envoy's 15 s                     |
| `api.yourdomain.com`                   | `api`          | `backend-svc` (public role); `/api/realtime` and `/socket.io`: `backend-realtime-svc` | 3100  | Envoy's 15 s; realtime 3600 s    |
| `rpc.yourdomain.com`                   | `rpc`          | `backend-svc` (public role)                                                           | 50051 | 960 s                            |
| `admin-rpc.yourdomain.com`             | `admin-rpc`    | `backend-admin-svc` (admin role)                                                      | 50071 | 960 s                            |
| `/otlp` on `api.`, the apex and `www.` | `browser-otlp` | `otel-gateway` in namespace `monitoring` ([Browser telemetry](#browser-telemetry))    | 4319  | Envoy's 15 s                     |

- **Install, once per cluster**: Envoy Gateway (it brings the Gateway API
  CRDs) and the `envoy` GatewayClass:
  ```bash
  helm upgrade --install eg oci://docker.io/envoyproxy/gateway-helm --version v1.10.1 \
    -n envoy-gateway-system --create-namespace
  kubectl apply -f infra/k8s/cluster/gatewayclass.yaml
  ```
  Envoy Gateway runs the proxies in `envoy-gateway-system`, the namespace the
  network policies admit.
- **TLS**: each listener has its own certificate (`site-tls`, `site-www-tls`,
  `app-tls`, `api-tls`, `rpc-tls`, `admin-rpc-tls`), issued and renewed by cert-manager from the
  `cert-manager.io/cluster-issuer: letsencrypt-prod` annotation; cert-manager
  needs Gateway API support on (`config.enableGatewayAPI=true`,
  [Cluster and add-on upgrades](#cluster-and-add-on-upgrades)) and a
  `ClusterIssuer` named `letsencrypt-prod` (HTTP-01). One certificate for all
  hosts would make Envoy Gateway turn HTTP/2 off on every listener (it reports
  `OverlappingTLSConfig`), and gRPC clients need HTTP/2 on `rpc.`.
- **Timeouts**: Envoy ends a request after 15 s unless the route sets
  `timeouts.request`. The realtime paths of `api` allow an hour (a stream is
  one long request), `rpc` and `admin-rpc` 16 minutes (above the 15-minute
  stream lifetime; unary calls end at the server's 10 s deadline). The rest of
  `api`, the console and the site stay at 15 s, but for the site's `/api/live`,
  a stream too, which has an hour. `ClientTrafficPolicy` keeps an idle connection an hour.
- **Body size**: Envoy streams request bodies and sets no size limit; the
  backend's own limits apply (5 MB avatar, 1 MiB per RPC message).
- **Client addresses**: rate limits and lockouts key on the right-most
  `X-Forwarded-For` hop, which Envoy appends. Envoy Gateway's Service uses
  `externalTrafficPolicy: Local` by default, so behind a cloud load balancer
  Envoy sees the client's address, not a node's.
- **Admin RPC**: the `SecurityPolicy` `admin-rpc` refuses every client except
  the networks in its `clientCIDRs`, so the console's administration pages work
  only from the office or VPN. It is a second fence: every call still needs a
  token whose role the policy allows.
- **Realtime**: `/api/realtime` and `/socket.io` on `api.` go to
  `backend-realtime-svc`, every other path but `/otlp` to `backend-svc`.
- **Nothing else is routed**: the internal role, the worker, the scheduler and
  every ops port (9464: health and metrics) have no route.
- **RPC**: browsers call the backend's public RPC listener with the Connect
  protocol (plain HTTP/1.1); gRPC clients use HTTP/2 on the same host. The
  gateway forwards `rpc.` to `backend-svc:50051` without translation. CORS is
  the backend's `CORS_ORIGIN` allow-list (`transport/rpc/rpc-cors.ts`).
  `admin-rpc.` works the same way against `backend-admin-svc:50071`. Point
  helm's `VITE_RPC_URL` at `https://rpc.yourdomain.com` and its
  `VITE_ADMIN_RPC_URL` at `https://admin-rpc.yourdomain.com`.

Moving an existing cluster from ingress-nginx, without downtime:

1. Install Envoy Gateway and the GatewayClass, and turn on cert-manager's
   Gateway API support.
2. Apply the overlay. `kubectl apply` adds the Gateway and routes and leaves
   the old Ingress serving (it does not prune). Wait for the certificates
   (`kubectl get certificate -n tropis`) and for the Envoy Service's
   external address.
3. Check every host against the new address before DNS moves:
   `curl --resolve api.yourdomain.com:443:<envoy address> https://api.yourdomain.com/api/health`.
4. Point DNS at the Envoy address. Once the old address gets no traffic (the
   DNS TTL, plus a margin), delete the Ingress
   (`kubectl -n tropis delete ingress app-ingress`) and uninstall
   ingress-nginx.

Rolling back before step 4's deletion is pointing DNS back.

### Network policy

`infra/k8s/base/networkpolicy.yaml` default-denies all ingress in the
namespace, then allows:

| Policy                                                | Target                                       | Allows                                                                                                                                                                                               | Ports                        |
| ----------------------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `allow-helm-from-ingress`                             | `app: helm`                                  | ingress from namespace `envoy-gateway-system`                                                                                                                                                        | 8080                         |
| `allow-harbor-from-ingress`                           | `app: harbor`                                | ingress from namespace `envoy-gateway-system`                                                                                                                                                        | 4000                         |
| `allow-backend`                                       | `app: backend-public`                        | ingress from namespace `envoy-gateway-system` (the `api.` and `rpc.` hosts) and from `app: harbor`                                                                                                   | 3100, 50051                  |
| `allow-backend-admin`                                 | `app: backend-admin`                         | ingress from namespace `envoy-gateway-system` (the `admin-rpc.` host)                                                                                                                                | 50071                        |
| `allow-backend-realtime`                              | `app: backend-realtime`                      | ingress from namespace `envoy-gateway-system` (`/api/realtime` and `/socket.io` of the `api.` host)                                                                                                  | 3100                         |
| `allow-acme-solver`                                   | `acme.cert-manager.io/http01-solver: "true"` | ingress from namespace `envoy-gateway-system`: cert-manager's short-lived pods that answer Let's Encrypt                                                                                             | 8089                         |
| `allow-backend-internal-grpc`                         | `app: backend-internal`                      | ingress only from pods labelled `tropis.io/internal-rpc-client: "true"` (no pod carries it: no backend role calls the internal tier)                                                                 | 50061                        |
| `allow-backend-ops`                                   | `component: backend`                         | ingress from namespace `monitoring` (Prometheus); kubelet probes are not subject to policies                                                                                                         | 9464                         |
| `allow-dns-egress`                                    | all pods                                     | egress to DNS in any namespace                                                                                                                                                                       | 53 UDP/TCP                   |
| `allow-backend-egress`                                | `component: backend`                         | egress to any destination on the datastore, broker, signing (50052), Vault, OTel, SMTP and HTTPS ports it uses, including the TLS ports of managed Redis (6380), ClickHouse (8443) and Pulsar (6651) | per port                     |
| `allow-internal-rpc-client-egress`                    | `tropis.io/internal-rpc-client: "true"`      | egress to `app: backend-internal`                                                                                                                                                                    | 50061                        |
| `allow-restore-drill-egress` (in `components/backup`) | `app: restore-drill`                         | egress to the backup bucket and the Pushgateway                                                                                                                                                      | 443, 9091                    |
| `allow-backup-egress`                                 | `app: backup`                                | egress to MongoDB, PostgreSQL, ClickHouse HTTP(S) and the off-site bucket (HTTPS)                                                                                                                    | 27017, 5432, 8123, 8443, 443 |
| `allow-harbor-egress`                                 | `app: harbor`                                | egress to `app: backend-public`; the collector in namespace `monitoring`; HTTPS to public addresses only (GitHub's releases)                                                                         | 3100, 50051, 4318, 443       |

The internal RPC tier also has its own ClusterIP Service
(`backend-internal-svc`) so the public Service can never route to it, and
callers still need a valid `x-service-token`. A pod that calls the internal
tier gets the label `tropis.io/internal-rpc-client: "true"`, which admits it
through `allow-backend-internal-grpc` and lets it out through
`allow-internal-rpc-client-egress`; nothing else reaches 50061. The policies
assume the gateway's Envoy proxies run in a namespace labelled
`kubernetes.io/metadata.name=envoy-gateway-system` ([Gateway](#gateway)).

`allow-dns-egress` selects every pod with `policyTypes: [Egress]`, so under a
CNI that enforces NetworkPolicy every pod is egress-isolated and may send only
what an egress policy allows. helm gets DNS only, which is
enough because it is static and opens no outbound connection. `allow-backend-egress` restricts
the backend by port, not by destination, because its datastores run outside
the namespace at addresses the base cannot know; tighten its `to:` with
`ipBlock` CIDRs once a cluster's datastore addresses are fixed. Datastores
outside the cluster need their own allow-lists for the backend's egress
addresses. On a CNI that does not enforce NetworkPolicy, none of these
policies has any effect.

### Signed images

The deploy checks each image's provenance before it pins the digest
([Tags and registry](#tags-and-registry)), but whoever may write to the cluster can
apply something else. So the cluster checks too, as each pod is created in
`tropis` and `tropis-staging`:

| Policy (`infra/k8s/cluster/`) | Refuses                                                                                                                                | Checked by                    |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `known-images.yaml`           | an image that is neither ours nor one of the tools the backup, its drill, the init steps and cert-manager use                          | Kubernetes                    |
| `signed-images.yaml`          | one of ours named by tag, or without the provenance `ci.yml` signs on `master`: built elsewhere, from a branch, or by another workflow | [Kyverno](https://kyverno.io) |

Once per cluster, with the placeholders replaced:

```bash
kubectl create -f https://github.com/kyverno/kyverno/releases/download/v1.20.0/install.yaml
kubectl apply -f infra/k8s/cluster/known-images.yaml -f infra/k8s/cluster/signed-images.yaml
```

- Kyverno asks the registry and Sigstore, so it needs egress to both, and for a
  private registry a pull secret in its namespace (`spec.credentials.secrets`).
- When it cannot answer, no new pod of these namespaces starts; running ones
  are left alone. In production run its admission controller with three
  replicas. In an emergency, `kubectl delete imagevalidatingpolicy signed-images`
  lifts the check; that needs cluster rights and is in the audit log.
- An image pushed by hand ([Tags and registry](#tags-and-registry)) no longer
  runs there.

### Autoscaling and disruption budgets

`infra/k8s/overlays/prod/hpa.yaml`:

| HPA                            | Target                   | Min–max | Metrics                                |
| ------------------------------ | ------------------------ | ------- | -------------------------------------- |
| `backend-public-hpa`           | backend-public           | 3–10    | CPU 70 %                               |
| `backend-worker-relay-hpa`     | backend-worker-relay     | 2–4     | unpublished events, 50 a pod; CPU 70 % |
| `backend-worker-events-hpa`    | backend-worker-events    | 2–10    | unread messages, 200 a pod; CPU 70 %   |
| `backend-worker-jobs-hpa`      | backend-worker-jobs      | 2–6     | waiting jobs, 50 a pod; CPU 70 %       |
| `backend-worker-workflows-hpa` | backend-worker-workflows | 2–4     | CPU 70 %                               |
| `backend-realtime-hpa`         | backend-realtime         | 2–10    | CPU 70 %                               |
| `helm-hpa`                     | helm                     | 2–6     | CPU 70 %                               |

harbor has no HPA. The HPA targets carry no `replicas` in the overlays
([Overlays](#overlays)). None scales on memory: a Node process's resident
memory (V8 heap plus the OTel instrumentation) rarely shrinks after a peak, so
a memory target would hold the replica count at its high-water mark; memory
is alerted on instead (`ContainerMemoryNearLimit`, `HeapNearLimit`).
Utilization is measured against the container `requests`, so set the requests
from a step-load measurement on the target cluster and tune min/max from it
(see [testing.md](testing.md#load-tests)); `HpaAtMaxReplicas` fires when an
HPA has no room left. The cluster needs metrics-server.

The worker's load is what waits for it: a consumer that waits on a database is
slow at 10 % CPU. So each [worker profile](architecture.md#worker-profiles) is
a Deployment with an HPA of its own, made by [KEDA](https://keda.sh) from a
`ScaledObject` whose triggers are the queue lengths in Prometheus. The largest
one decides. Temporal's queue is not in Prometheus, so the workflows profile
scales on CPU. When Prometheus does not answer, the worker keeps the pods it has.
More pods help only as far as the subscription is shared out: a key-shared one
keeps the messages of one key on one pod. The thresholds are starting values;
the right one is what a pod works off in the delay you accept, from a load
test.

backend-public, backend-admin, backend-internal, backend-realtime,
each worker profile, helm and harbor have a PodDisruptionBudget with `maxUnavailable: 1`, not `minAvailable: 1`:
with a single replica (staging, or an HPA at its floor) `minAvailable: 1`
allows no eviction at all and blocks every node drain and cluster upgrade.
The scheduler has none: a drain restarts it and the next tick enqueues again.

### Capacity and cost

`quota.yaml` in each overlay caps what the environment may request, and gives
a container that names no limit a small one. `infra/k8s/check-overlays.mjs`
adds up every workload at its HPA maximum during a rollout and compares:

| At full scale        | prod            | staging        |
| -------------------- | --------------- | -------------- |
| Pods                 | 76 of 90        | 31 of 40       |
| CPU requested        | 6.98 of 8       | 1.96 of 3      |
| Memory requested     | 17.0 of 20 Gi   | 4.8 of 6 Gi    |
| MongoDB connections  | 9,920 of 16,000 | 3,328 of 4,000 |
| Postgres connections | 930 of 1,000    | 320 of 400     |

The pools are ceilings, opened on demand: 256 MongoDB and 20 Postgres connections
a process, 64 and 10 for a worker, which does tens of things at once where an API
does hundreds. The limits are placeholders: put
your databases' own numbers in `DATABASE_CONNECTIONS`. Raising an HPA maximum
past any of them fails CI; the answers are a smaller pool
(`MONGODB_MAX_POOL_SIZE`, at least `RPC_MAX_IN_FLIGHT` on a role that serves
RPC), a pooler such as PgBouncer, or a bigger database.

Every object and pod carries `environment`, `cost-center` and
`app.kubernetes.io/part-of`, and CI refuses a workload without them
(`infra/policy/workloads.rego`). OpenCost turns requests into money by those
labels: the dashboard **Cost** in Grafana shows it by namespace, component and
cost centre, with the storage, and next to it who uses the application, by
tenant (`tropis_tenant_requests_total`). A tenant's share of the requests is a
hint at its share of the cost, not a bill: one export costs more than a
thousand reads.

What the requests come to in a month, as an **estimate**:

`replicas × 730 h × (CPU × $0.031611 + GiB × $0.004237) + GiB of disk × $0.10`

The prices are examples (one cloud's list price for on-demand nodes, and its
general-purpose disk); put your own in
`infra/k8s/monitoring/values/opencost.yaml`. Not in it: the managed datastores,
which cost more than all of this, traffic, the control plane, and the part of a
node nobody requested.

| Component                            | Requests, each (CPU / memory) | Replicas, quiet to full | $ a month           |
| ------------------------------------ | ----------------------------- | ----------------------- | ------------------- |
| backend-public                       | 0.1 / 256Mi                   | 3–10                    | 9–31                |
| the four backend-worker-<profile>    | 0.1 / 256Mi                   | 8–24                    | 25–74               |
| backend-realtime                     | 0.1 / 256Mi                   | 2–10                    | 6–31                |
| backend-admin                        | 0.05 / 128Mi                  | 2                       | 3                   |
| backend-scheduler                    | 0.025 / 96Mi                  | 1                       | 1                   |
| backend-internal                     | 0.05 / 128Mi                  | 0                       | 0                   |
| helm                                 | 0.05 / 64Mi                   | 2–6                     | 3–8                 |
| harbor                               | 0.1 / 128Mi                   | 2                       | 5                   |
| **The application, prod**            | 1.7 / 4Gi quiet               |                         | **52–153**          |
| The application, staging             | 0.65 / 1.4Gi quiet            |                         | 19–31               |
| Observability                        | 1.4 / 4.1Gi, 107Gi of disk    |                         | 55, and 1.50 a node |
| Data platform, Spark idle to working | 3.4 / 11.4Gi                  |                         | 113–122             |

The workers and Jobs are the ones to put on spot nodes: messages are redelivered
and jobs retried. The API roles are not.

**What stops when idle**: Spark ([Data platform](#data-platform)), and
`backend-internal`, which has no caller. The rest does not: the API must answer
the first request, the worker's consumers hold leases and the outbox relay
polls, and the smallest pods are cheaper than the wait for a cold one.

## Deploying

### Pipeline

One set of images goes the whole way; each step only adds a tag to it
([Tags and registry](#tags-and-registry)):

```
push to master ──► ci.yml            every check; build, scan, push    sha-<commit>
               ──► deploy-staging.yml   roll out, smoke, end-to-end    staging-<commit>
tag vX.Y.Z     ──► ci.yml            every check, builds no image
               ──► deploy-prod.yml   wait for staging-<commit>         vX.Y.Z
                                     approval, roll out, smoke
```

Neither workflow talks to the cluster. A deploy is a commit on the branch
`deploy/<env>` (`.github/scripts/promote.sh`): the release's `infra/k8s` with
every image pinned by digest and `SERVICE_VERSION` set. Argo CD sees it, syncs it,
and the workflow asks Argo CD how it went (`wait-for-argocd.sh`).

**Staging** (`deploy-staging.yml`) starts when CI succeeded on a push to
`master`. It resolves the images CI pushed to their digests, verifies each
one's build provenance (`gh attestation verify`), commits them to
`deploy/staging`, and once Argo CD has rolled that out asks the environment from
outside (`.github/scripts/smoke.sh`: API, RPC, console and its configuration,
public site) and runs the Playwright suite against it. Then it tags them
`staging-<commit>`. A failure leaves the commit on staging to be looked at; the
next one replaces it. Commits that arrive during a run wait, and only the newest
is kept.

**Production** (`deploy-prod.yml`) starts when CI succeeded on a tag
`vX.Y.Z`. One deploys at a time; of those that wait, GitHub keeps the newest.

1. The job `images` checks the tag and waits up to 90 minutes for
   `staging-<commit>`. A release whose staging run was replaced by a newer commit
   never gets it: run `gh workflow run deploy-staging.yml -f commit=<sha>`, then
   re-run the job. It tags the same digests with the version.
2. The job `deploy`, in the `production` environment, waits for a required
   reviewer. Until then nothing has changed.
3. It commits the release to `deploy/prod`.
4. Argo CD applies it in waves (`argocd.argoproj.io/sync-wave` in the
   manifests), each once the one before is healthy: config and keys; the
   migrations; the workers; scheduler, internal, admin and realtime; public, through its
   [canary](#canary); helm and harbor; routes. Consumers go first because an older
   one would acknowledge and drop an event type it does not know. A role that does
   not come up fails the sync after ten minutes without progress, and the waves after it keep the old release. What a release no longer has is pruned
   at the end.
5. The job runs `smoke.sh` against production: pods can be ready behind a
   broken route or certificate.
6. If the sync or the smoke test fails, it commits the release before this one
   again, in the opposite order, waits for that and fails ([Rollback](#rollback)).

Merging the release PR that release-please maintains
([CONTRIBUTING.md](../CONTRIBUTING.md#deploy)) creates that tag.
`.github/workflows/release-please.yml` runs the action with
`secrets.RELEASE_PLEASE_TOKEN`, falling back to `github.token`. GitHub does not
start workflows for events created by `GITHUB_TOKEN`, so the tag starts CI
(and with it `deploy-prod.yml`) only when `RELEASE_PLEASE_TOKEN` holds a personal access
token or GitHub App token that can push tags. Without it, push the tag by hand
from a user account.

### Canary

A release of the public API is tried on part of the traffic before all of it
(`infra/k8s/components/canary`, in staging and prod):

| Step | New pods take | Then                                                   |
| ---- | ------------- | ------------------------------------------------------ |
| 1    | 10 %          | five looks at their errors and slow calls, 1 min apart |
| 2    | 50 %          | the same                                               |
| 3    | all           | the old pods go                                        |

The looks read Prometheus for the new pods alone: at most 1 % of the calls may
fail on our side and 5 % take over half a second. The second bad look sends all
traffic back to the old release within seconds, and the sync fails, so
nothing after the API is deployed. A Prometheus that does not answer fails the
release too; no traffic at all does not.

The share is a share of pods: with three, step 1 is one pod in four. Both
versions serve at once for about twelve minutes, on the same database, which is
why schema changes come in two releases
([Rollback](#2-database-forward-compatible-migrations-only)). Going back to one
of the last three releases skips the steps.

To watch or decide by hand, with the `kubectl argo rollouts` plugin:
`get rollout backend-public -n tropis --watch`, `promote` (skip the wait),
`abort`. Only this role has a canary; `components/canary` says why.

### Before a rollout

The schema needs no step of its own: every deploy runs the `backend-migrate`
Job after the configuration and before the first new pod, and a failed one ends
the deploy there, with the old release still serving ([Migrations](#2-database-forward-compatible-migrations-only)).
The rest is the operator's, against the target environment.

1. **The accounts.** The migrations sign in with accounts of their own, which
   may create and alter; no serving role is given them. They go to Vault as
   `MIGRATE_MONGODB_URI`, `MIGRATE_POSTGRES_USER` / `_PASSWORD` and
   `MIGRATE_CLICKHOUSE_USER` / `_PASSWORD` (empty for a store that is off). On
   PostgreSQL, as its administrator, in the database, with the backend's and the
   [backup's](#nightly-off-site-backup) users next to it:

   ```sql
   CREATE EXTENSION IF NOT EXISTS vector;
   CREATE ROLE tropis_tenant_scope NOLOGIN;
   CREATE ROLE tropis_migrate LOGIN PASSWORD '…' IN ROLE tropis_tenant_scope;
   GRANT CREATE ON SCHEMA public TO tropis_migrate;
   CREATE ROLE tropis_app LOGIN PASSWORD '…' IN ROLE tropis_tenant_scope;      -- POSTGRES_USER
   CREATE ROLE tropis_backup LOGIN BYPASSRLS PASSWORD '…' IN ROLE pg_read_all_data;
   ```

   On ClickHouse:

   ```sql
   CREATE USER tropis_migrate IDENTIFIED BY '…';
   GRANT ALL ON logs.* TO tropis_migrate WITH GRANT OPTION;
   GRANT CREATE ROLE ON *.* TO tropis_migrate;
   GRANT SELECT(database, table, command, is_done, latest_fail_reason)
     ON system.mutations TO tropis_migrate WITH GRANT OPTION;
   CREATE ROLE IF NOT EXISTS tropis_backend;
   CREATE USER tropis_app IDENTIFIED BY '…' DEFAULT ROLE tropis_backend;      -- CLICKHOUSE_USER
   ```

   What `tropis_backend` may do is a migration (`0007-backend-role`,
   `0008-audit-event-id`, `0009-backend-mutations`): read and insert, delete a person's events and see
   how far that deletion is, and never change or delete an entry of
   `logs.audit_log_v2`. The migrations' and the backup's accounts are the
   only others: give `default` a password nobody uses, or close it to the network.

2. **Steps by hand.** `backend-migrate`'s log names a migration it left to an
   operator, and why (today `0004-tracking-retention`, which deletes old rows).
   Run it with the image of the release, when what it deletes may go:

   ```bash
   node dist/role/main.js status                       # applied, pending, by hand
   node dist/role/main.js up 0004-tracking-retention
   ```

   After the release that brings `0008-audit-event-id`, run the `INSERT` at the
   end of that file once more, as ClickHouse's administrator: it copies the audit
   entries the old pods wrote during the rollout.

3. **Pulsar namespace.** Topics live in `PULSAR_NAMESPACE`, one per
   environment (`tropis/staging`, `tropis/prod`), so environments that share a
   cluster never read each other's events. Create it, with its topics and who
   may use them ([Pulsar access](#pulsar-access)):

   ```bash
   infra/pulsar/setup.sh tropis/prod
   ```

4. **Temporal namespace.** `TEMPORAL_NAMESPACE` is one per environment too, or
   staging's workers would take production's tasks. The backend does not create
   it:

   ```bash
   temporal operator namespace create --namespace tropis-prod --retention 720h
   ```

5. **Register every tenant.** Sign-up, login and every token of a tenant that
   is not in the tenant directory are refused, so register each tenant,
   including the console's (`VITE_TENANT_ID`) and `OAUTH_TENANT_ID`. The first one, before any
   operator exists, is written to the database:

   ```bash
   MONGODB_URI='<production uri>' make tenant-create ID=<tenant> NAME='<name>' BOOTSTRAP=true  # SELF_SIGNUP=true only for open sign-up
   ```

   Once the backend runs, create the first account in it (with `SELF_SIGNUP=true`,
   by signing up), and make it the platform's operator and, where it should
   also administer that tenant, its admin:

   ```bash
   MONGODB_URI='<production uri>' make promote-operator USER_ID=<id> TENANT_ID=<tenant>
   MONGODB_URI='<production uri>' make promote-admin USER_ID=<id> TENANT_ID=<tenant>
   ```

   The id is on the account's profile page: MongoDB holds the email encrypted,
   so it cannot be looked up there.

   Every further tenant goes through `TenantAdminService` as that operator,
   from a network `admin-rpc.` admits:

   ```bash
   OPERATOR_EMAIL=<email> OPERATOR_PASSWORD='<password>' TENANT_ID=<the operator's tenant> \
     RPC_URL=https://rpc.yourdomain.com ADMIN_RPC_URL=https://admin-rpc.yourdomain.com \
     HEALTH_URL=https://api.yourdomain.com/api/health \
     make tenant-create ID=<tenant> NAME='<name>'
   ```

   On a database that already holds users, register every tenant they belong
   to at once (self sign-up off, existing directory entries left untouched):

   ```bash
   mongosh '<production uri>' --eval '
     db.users.distinct("tenantId").forEach((id) =>
       db.tenants.updateOne(
         { _id: id },
         { $setOnInsert: { name: id, status: "active", selfSignup: false, createdAt: new Date(), updatedAt: new Date() } },
         { upsert: true },
       ),
     );'
   ```

6. **Per-role Secrets, `API_KEY_SEAL_KEY` and `USER_DATA_KEY`.** Write both keys
   (and an empty `_PREVIOUS` of each) and `KEYS_DATA_TOKEN` to Vault before
   applying the overlay, or their Secrets do not sync and the backend does not
   start. Users from before `USER_DATA_KEY` stay readable in MongoDB until
   `users:reseal` ([Rotation](#rotation)) has run: run it as soon as the release
   is out.

   An older release cannot find users created or changed since, so the two must
   not serve side by side, and rolling back past this one locks those users out.
   Take the old public and admin pods away first, and skip the canary's steps
   this once; nobody can sign in until the new ones are up:

   ```bash
   kubectl -n argocd patch app tropis-prod --type merge -p '{"spec":{"syncPolicy":{"automated":null}}}'   # or self-heal brings them back
   kubectl -n tropis scale rollout/backend-public deploy/backend-admin --replicas=0
   # approve the release, then:
   kubectl apply -f infra/argocd/app-prod.yaml                                         # syncs again: migrations, then the pods
   kubectl -n tropis scale rollout/backend-public --replicas=3                         # the HPA goes on from there
   kubectl argo rollouts -n tropis promote --full backend-public
   ```

   A cluster that ran with the single `backend-secret` deletes it once every
   Deployment runs on its own. Partner keys from the former `API_KEYS`
   variable are not carried over: issue each partner a new one.

7. **`key_shared` subscriptions.** `user-processor-sub` and
   `membership-graph-sub` on `user-events` are `key_shared`, and Pulsar refuses
   a consumer whose type differs from the subscription's while other consumers
   are connected. Where those subscriptions exist as `Shared`, either scale
   the event worker to 0 and then roll out (no backlog is lost; through KEDA,
   which would undo a `kubectl scale`; the `ScaledObject` is `backend-worker`
   on a cluster that still has the single worker, and goes with it in step 10), or, once the
   workers holding them have stopped, drop the subscription, which discards
   its unacknowledged backlog:

   ```bash
   kubectl -n tropis annotate scaledobject/backend-worker-events autoscaling.keda.sh/paused-replicas=0   # option 1, then roll out
   kubectl -n tropis annotate scaledobject/backend-worker-events autoscaling.keda.sh/paused-replicas-    # once it is out
   pulsar-admin topics unsubscribe persistent://tropis/prod/user-events -s user-processor-sub     # option 2
   pulsar-admin topics unsubscribe persistent://tropis/prod/user-events -s membership-graph-sub
   ```

   Each effect of a user event has a `key_shared` subscription of its own;
   `user-processor-sub` keeps the search index. The new ones
   (`user-similarity-sub`, `user-profile-cache-sub`, `user-avatars-sub`,
   `user-welcome-email-sub`, `user-onboarding-sub`, and the features'
   `tracking-user-erasure-sub`, `analytics-user-erasure-sub` and
   `points-user-erasure-sub`) are created by the first new worker and start at the
   oldest event the topic still holds. During the rollout an old worker may
   apply the same event too; every effect is safe to repeat.

8. **The console's tenant** is `VITE_TENANT_ID` in the overlay's `helm-config`
   ([Frontends](#frontends-endpoints-are-set-when-the-container-starts)).

9. **Renamed event types.** The release emits the user events as
   `identity.user.created` / `updated` / `deleted`. Messages already in
   `user-events`, its `-DLQ` or unrelayed outbox rows under the old names
   `user.created` / `user.updated` / `user.deleted` are still consumed:
   every consumer accepts `LEGACY_EVENT_TYPES` and needs no operator step. A
   consumer outside this repository that matches on the type adds the new
   names before this release. The pipeline rolls the worker role first,
   because an older worker does not know the new names and would acknowledge
   and drop them. Removing legacy acceptance is a later step,
   taken only once no old-named message can still arrive
   ([api-conventions.md](api-conventions.md#event-payloads)).

10. **One worker Deployment became four.** A cluster that ran the single
    `backend-worker` still has it after the rollout, because `kubectl apply`
    deletes nothing (Argo CD prunes it by itself). The two can run side by side,
    so remove the old one once the four are Ready:

    ```bash
    kubectl -n tropis delete scaledobject/backend-worker pdb/backend-worker deploy/backend-worker --ignore-not-found
    ```

11. **A new topic.** Suspending a tenant publishes to `tenant-events`: run
    `infra/pulsar/setup.sh` before the rollout ([Pulsar access](#pulsar-access)).

12. **The search index has versions now.** The plain `users` index is served
    until `make projection-rebuild PROJECTION=user-search` replaces it
    ([Search index versions](#search-index-versions)).

13. **The audit trail has a new table, and erasures follow ClickHouse's work.**
    Before the rollout, as ClickHouse's administrator, let the migrations'
    account pass on a look at `system.mutations`, or `0009-backend-mutations`
    fails:

    ```sql
    GRANT SELECT(database, table, command, is_done, latest_fail_reason)
      ON system.mutations TO tropis_migrate WITH GRANT OPTION;
    ```

    After it, run the `INSERT` at the end of `0008-audit-event-id.sql` once more
    (it copies what the old pods wrote), move queries of `logs.audit_log` to
    `logs.audit_log_v2 FINAL`, and send again the `identity.user.erased` messages
    that wait in the `-DLQ` of `tracking-user-erasure-sub` and
    `analytics-user-erasure-sub`.

14. **The keys service speaks mutual TLS.** An overlay that lists
    `components/keys` lists `components/mtls` too, with cert-manager and the
    internal CA in place. Both sides change in one rollout: calls between an old
    and a new pod fail until it is over, so sign-in is down for that time.

15. **`USER_DATA_KEY` was rotated before?** Run `users:reseal --confirm` again
    before you empty `USER_DATA_KEY_PREVIOUS`: earlier releases left the tenants'
    lookup keys wrapped with the old one.

16. **The outbox connector leaves out one field more** (`target`, of an audit
    entry). Where the lake runs, apply `data/debezium` before the rollout.

17. **A dead letter is kept once, not once per subscription.** What waits in the
    old `<subscription>-DLQ` subscriptions is not listed any more: redrive it
    before the rollout (for step 13, call `PurgeUser` after it instead). Once no
    old worker runs, remove those subscriptions, or their copies keep
    `PulsarDeadLetterBacklog` firing. A local stack with old volumes needs the
    same. For each topic of `infra/pulsar/access.txt` that ends in `-DLQ`:

    ```bash
    topic=persistent://tropis/prod/user-events-DLQ
    for s in $(pulsar-admin topics subscriptions "$topic" | grep -- '-DLQ$'); do
      pulsar-admin topics unsubscribe "$topic" -s "$s"
    done
    ```

18. **The admin role reads the audit log from ClickHouse.** Its Secret has
    `CLICKHOUSE_PASSWORD` too now
    (`infra/k8s/components/external-secrets/external-secret.yaml`); without it
    the console's Operations page cannot show the log. No new key in Vault.

19. **A redriven message goes to one subscription only.** A worker of an earlier
    release does not know that and handles it like any other, protected by its
    seen marker for a day. Redrive older dead letters once every worker is new.

### Post-deploy verification

```bash
kubectl -n tropis get pods
curl -sf https://api.yourdomain.com/api/health  # {"status":"ok"}; the admin role's dependencies are on the console's System page, every role's on its /readyz
kubectl -n tropis port-forward deploy/backend-worker-events 9464:9464 & curl -sf localhost:9464/readyz | jq .
```

Then compare error rate and latency in Grafana and traces in the tracing
backend against the previous release.

## Data platform

Optional, and apart from the application: its own namespace (`tropis-data`), its
own Argo CD project and its own releases, so neither can break the other's
deploy. Unread events are the one thing between them: before you remove the lake,
or leave it off for days, drop its Pulsar subscription
([TrackingBacklogNearQuota](runbooks.md#trackingbacklognearquota)). Each layer keeps its manifests beside its files (`data/<layer>/k8s.yaml`,
the Flink jobs in `services/flink/k8s`); `data/k8s` puts them together. Kafka,
PostgreSQL, ClickHouse and S3 are outside the cluster, as for the application.

Try it on this machine: `make up-lakehouse`, then `make kind-data` (Docker needs
about 12 GB for both).

**What each part keeps, and what it asks for** (requests; one replica each):

| Part                              | Keeps                                    | Back up                                                          | CPU / memory               | Managed in its place                    |
| --------------------------------- | ---------------------------------------- | ---------------------------------------------------------------- | -------------------------- | --------------------------------------- |
| Lake files                        | every row                                | the bucket's versioning and a copy elsewhere                     | —                          | S3 as it is                             |
| Polaris                           | which files make up a table (PostgreSQL) | **its database, with the lake**: neither reads without the other | 0.1 / 512Mi                | AWS Glue, Snowflake Open Catalog        |
| Flink jobs (two)                  | how far each has read (S3 savepoints)    | no: lost, they read again and silver drops the repeats           | 1.4 / 5Gi                  | Amazon Managed Service for Apache Flink |
| Kafka Connect and schema registry | position and schemas (Kafka topics)      | no: Kafka replicates them                                        | 0.3 / 1.1Gi                | Confluent Cloud, MSK Connect            |
| Trino                             | nothing                                  | no                                                               | 0.5 / 2Gi                  | Athena, Starburst Galaxy                |
| Spark                             | nothing                                  | no                                                               | 0.2 / 1.5Gi while it works | EMR Serverless, Databricks              |
| Airflow                           | history of runs (PostgreSQL)             | its database; the DAGs are in Git                                | 0.8 / 2.25Gi               | MWAA, Astronomer                        |
| Superset                          | charts made in the UI (PostgreSQL)       | its database; the shipped dashboards are in Git                  | 0.2 / 512Mi                | Preset                                  |

`lake-metrics` (0.05 / 64Mi) tells Prometheus how fresh the lake is; the alerts
and what to do: [runbooks.md](runbooks.md#data-platform).

**When idle.** Spark works for minutes a night, so it runs only while Airflow has a
run that needs it: KEDA asks Airflow's database (`overlays/prod/spark-idle.yaml`),
and the job waits, since Spark's client keeps trying for ten minutes. Trino stays:
it is one node without workers, `lake-metrics` asks it every minute and dbt every
hour, and a query from Superset or a person will not wait a minute for a JVM.
With separate workers, they are what to scale. The Flink jobs read all day.

Together 3.4 CPU and 11 GB of memory all day, several times the application's
own ([what it costs](#capacity-and-cost)). For a small product the managed query engine and catalog are cheaper than
the people who run these; the tables are Iceberg either way, so moving is a
change of settings and not of data. Marquez (lineage) is for development only
and has no manifests: its images are amd64 only and its last release is of 2024.

**Installing it**

1. Kafka with `cdc.tropis.outbox` allowed and a login for all four clients (the
   registry, Debezium, the topic Job, `OutboxToLakeJob`), three PostgreSQL databases (Polaris's
   with `data/polaris/schema.sql` run in it), and two buckets: the lake's, and one
   for the state of the Flink jobs, where nothing may expire files.
2. Vault: every key named in `data/k8s/overlays/prod/external-secret.yaml` at
   `secret/tropis-data`, and the role `tropis-data-eso` (`infra/vault/policy.hcl`).
   `TRINO_PASSWORDS`, `TRINO_GROUPS` and `TRINO_INTERNAL_SECRET` are below.
   `LAKE_PERSON_KEY` makes people's ids unreadable in the lake: another value
   later, and nobody in the old rows can be found or erased.
   `KAFKA_SASL_JAAS_CONFIG` is Kafka's own line for the login, such as
   `org.apache.kafka.common.security.scram.ScramLoginModule required username="…" password="…";`,
   and `SUPERSET_CLICKHOUSE_URI` where the dashboards read,
   `clickhousedb://<user>:<password>@<host>:8443/gold?secure=true`.
3. Addresses in `data/k8s/overlays/prod` (`config.env`, `flink.yaml`; without a
   Kafka login `KAFKA_SECURITY_PROTOCOL=PLAINTEXT` and its port), and the
   images: CI publishes `lake-airflow`, `lake-spark`, `lake-superset` and
   `lake-flink` as `sha-<commit>` when a change touches them. Name one with
   `kustomize edit set image` in a pull request; that is the release.
4. Once per cluster: KEDA, and the CA that signs Trino's certificate
   (`infra/k8s/cluster/internal-ca.yaml`, [Mutual TLS](#mutual-tls)).
5. `kubectl apply -f infra/argocd/data-platform.yaml`: the Flink operator (once per
   cluster, a project of its own) and the platform. The two wait for each other the
   first time and try again by themselves. The platform comes up in waves: settings
   and secrets, Polaris's realm, the services, the tables, then the jobs.

**Upgrading a job.** The operator stops the old version with a savepoint and
starts the new one from it. Tested in kind with 400 events written while a job
was replaced: 400 rows, none twice. A new version that cannot read the old state
does not start; give the changed operator a new `uid` and accept that it reads
its topic again, or put the old image back. The savepoints stay in the state bucket
(one a day and one for each upgrade).

**Who gets in.** Polaris, Spark and Airflow have no login for people and no route
from outside: `kubectl -n tropis-data port-forward svc/airflow 8088:8080`. Trino
and Superset each have a login, and keep the tenants apart:

|                                       | Platform staff                    | People of a tenant                                                                        | Anyone else |
| ------------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------- | ----------- |
| Trino (`data/trino/rules.json`)       | group `staff`: everything         | group `tenant-<id>`: read `lake.gold`, only rows of that tenant; no silver, no ClickHouse | nothing     |
| Superset (`data/superset/tenants.py`) | roles `Admin`, `Alpha`: every row | role `Tenant <id>`: the shipped dashboards, with that tenant's rows; no SQL Lab           | no rows     |

- **Trino** takes a name and password over TLS on 8443, from two keys in Vault:
  `TRINO_PASSWORDS` (a line `<name>:<bcrypt>` each, `htpasswd -nBC 10 <name>`) and
  `TRINO_GROUPS` (`staff:ann,ben`, `tenant-acme:cat`). A change is read within a
  minute of reaching the pod. `TRINO_INTERNAL_SECRET` is 32 random bytes in
  base64. The platform's own jobs call 8080, which only they reach, with a name
  and no password.
- **Superset** has a role for each id in `SUPERSET_TENANTS` (`config.env`); give a
  person exactly that role. One taken off the list opens nothing at the next start.
  A dataset made in the UI is staff's alone until the next start, and stays so when
  it has no `tenant_id` column.
- No route leads to either until you give them one. The network policies already
  admit the gateway to 8443 and 8088; Trino's needs a `BackendTLSPolicy` that names
  the CA in the Secret `trino-tls`.

`data/trino/access.test.sh` and `data/superset/tenants.test.sh` try both with two
tenants, in CI too. On this machine Trino asks for no password, so
`--user <name>` with a line in `data/trino/groups.txt` shows a tenant's view.
Network policies name who may call whom, and refuse the rest. The cluster's rule
for signed images covers the application's namespaces and not this one, which
runs other projects' images too.

## GitOps with Argo CD

Argo CD is the only way a release reaches staging or production: it syncs the
cluster to a branch, and CI only writes that branch ([Pipeline](#pipeline)).
Manifests are in `infra/argocd/`; install and UI access are in
`infra/argocd/README.md`.

| File                 | What                                                                                                                                                                             |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `project.yaml`       | AppProject `tropis`: this repo only, the namespaces `tropis` and `tropis-staging` only, cluster-scoped kind `Namespace` allowed, and the role `ci`                               |
| `app-prod.yaml`      | Application `tropis-prod`: `infra/k8s/overlays/prod` on the branch `deploy/prod`, automated sync with `prune` and `selfHeal`, `CreateNamespace=true`, `revisionHistoryLimit: 10` |
| `app-staging.yaml`   | Application `tropis-staging`: the same with `overlays/staging` on `deploy/staging`                                                                                               |
| `app-dev.yaml`       | Optional Application `tropis-dev` for the local kind cluster: `overlays/local-kind` on `master`                                                                                  |
| `data-platform.yaml` | The [data platform](#data-platform): projects `tropis-data` and `cluster-addons`, Applications `tropis-data` and `flink-operator`                                                |

Replace the placeholder repo URL in every file first; a private repo also
needs a repo credential (`argocd repo add ...` or a repo Secret). Then:

```bash
kubectl apply -f infra/argocd/project.yaml
kubectl apply -f infra/argocd/app-staging.yaml -f infra/argocd/app-prod.yaml
argocd proj role create-token tropis ci --expires-in 2160h   # ARGOCD_AUTH_TOKEN of both environments
```

The branches appear with the first deploy; until then an Application says that
its revision is unknown. The role `ci` may look at the project's Applications
and nothing else. Its token ends after 90 days: put the next one in both
environments before that.

Argo tracks `deploy/<env>` and not `master`, so a merged manifest reaches prod
only as part of a release that was approved. `tropis-prod` has no
`resources-finalizer`: deleting the Application leaves prod running.

Both ignore `/spec/replicas` on the HPA targets (backend-public,
backend-realtime, the four backend-worker-<profile>, helm) with `RespectIgnoreDifferences=true`, so self-heal
never scales them back against the HPA.

CI needs no cluster credentials, drift from a manual `kubectl edit` is reverted
within minutes, and every deploy is a commit whose diff is what changed. The Argo
UI shows per-app health, the live-vs-git diff, the running image tag and the
sync history. A sync that hangs (a hook that never ends) is stopped with
`argocd app terminate-op tropis-prod`.

Keeping the manifests in the app repo keeps the whole delivery path readable
in one place. To separate ownership, move `infra/k8s/` into its own repo, point
the Argo Applications at it, and have `promote.sh` push there.

## Secrets in production

The base carries no Secret. `infra/k8s/overlays/dev/secret.yaml` (and the
local-kind overlay on top of it) holds placeholder values for a dev cluster;
they are committed to git, so anyone who reads the repository could sign a
JWT with that `JWT_PRIVATE_KEY`. Staging and prod never include them: they sync
the same Secrets from Vault through the `components/external-secrets`
component, so a production deploy cannot reset one to a placeholder.

Each workload has its own Secret with the keys it uses and no other, so a
compromised pod gives away one role's credentials, not all of them:

| Secret                     | Read by                                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `backend-public-secret`    | backend-public                                                                                                            |
| `session-keys-secret`      | backend-public, or the keys service in its place (`components/keys`)                                                      |
| `api-keys-secret`          | backend-public and backend-admin, or the keys service in their place                                                      |
| `user-data-secret`         | backend-public, backend-admin, backend-internal and the four backend-worker-<profile>, or the keys service in their place |
| `backend-admin-secret`     | backend-admin                                                                                                             |
| `backend-internal-secret`  | backend-internal                                                                                                          |
| `backend-realtime-secret`  | backend-realtime                                                                                                          |
| `backend-worker-secret`    | the four backend-worker-<profile>                                                                                         |
| `backend-scheduler-secret` | backend-scheduler                                                                                                         |
| `backend-migrate-secret`   | the backend-migrate Job: accounts that may change a schema                                                                |
| `harbor-secret`            | harbor (optional: without it the poll is closed)                                                                          |
| `backup-stores-secret`     | the backup CronJob, with `backup-s3`                                                                                      |
| `neo4j-secret`             | Neo4j, backend-worker-events, backend-worker-jobs, backend-admin and backend-migrate; only with `components/neo4j`        |
| `restore-drill-s3`         | the restore drill: may read the backups and write none                                                                    |

`ROLE_ENV` (`apps/backend/src/config/env.validation.ts`) says which keys a role
is configured with, and the role validates only those at startup. Two unit
tests keep it true: `role-keys.spec.ts` compares it with the code each role
imports, `role-secrets.spec.ts` with these Secrets. A role that is handed a
credential it does not use logs `config.needless-secrets` at startup. All
Secrets select from one Vault path, so a shared value is rotated in one place.

As a second fence, a backend with `NODE_ENV=production` refuses to start when
a secret (`JWT_PRIVATE_KEY`, `API_KEY_SEAL_KEY`, ...) is one of the values committed to the repository
(`apps/backend/src/config/dev-secrets.constants.ts`; a unit test fails when a
file commits a value missing from that list), or when `MONGODB_URI` carries no
credentials ([MongoDB authentication](#mongodb-authentication)). Only the dev and local-kind
overlays set `ALLOW_DEV_SECRETS=true`, which accepts them; never set it
anywhere else.

### External Secrets Operator + Vault

`infra/k8s/components/external-secrets/` defines:

- `ServiceAccount` `vault-eso`: the identity ESO presents to Vault (no pod runs
  as it and it holds no static token);
- `SecretStore` `vault-backend`: Vault at
  `https://vault.vault.svc.cluster.local:8200`, KV v2 mount `secret`,
  Kubernetes auth with role `tropis-eso` (staging: `tropis-staging-eso`);
- one `ExternalSecret` (`external-secrets.io/v1`) for each Secret above, from
  Vault path `secret/tropis` (staging: `secret/tropis-staging`, written once in
  `overlays/staging/vault-path.yaml` and copied into every key by a kustomize
  `replacements`, so a key added later reads staging's path too), refreshed
  every hour;
- a `reloader.stakater.com/auto` annotation on the backend Deployments and the
  keys service: environment variables are read only when a container
  starts, so without it a rotated secret would reach the pods only at the next
  deploy. Stakater Reloader restarts the Deployments that read the Secret
  (rolling, within their PDBs) when ESO rewrites it.

The keys are listed one by one, so only these reach the pods' environment:

| Key                                                                                                                                   | Empty value means                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `JWT_PRIVATE_KEY`                                                                                                                     | never empty in the public role: signs access tokens (`make auth-keys` prints a set)                                                                                                                                                                                          |
| `JWT_PUBLIC_KEYS`                                                                                                                     | never empty in the admin, internal and realtime roles: what they verify tokens with; the public role adds its own key's                                                                                                                                                      |
| `AUTH_HMAC_KEY`                                                                                                                       | never empty in the public role: protects refresh tokens and the OAuth state (at least 32 characters)                                                                                                                                                                         |
| `AUTH_HMAC_KEY_PREVIOUS`                                                                                                              | no rotation in progress                                                                                                                                                                                                                                                      |
| `PULSAR_PUBLIC_TOKEN`, `PULSAR_ADMIN_TOKEN`, `PULSAR_WORKER_TOKEN`                                                                    | never empty in production: each role's `PULSAR_TOKEN` ([Pulsar access](#pulsar-access))                                                                                                                                                                                      |
| `KEYS_SERVICE_TOKEN`                                                                                                                  | the keys service is not used; with `KEYS_ADAPTER=native`, what the public role sends it, at least 32 characters. Whoever holds it can open a session as anyone                                                                                                               |
| `KEYS_ADMIN_TOKEN`                                                                                                                    | the same for the admin role, a different value: it issues partner API keys and cannot sign a token                                                                                                                                                                           |
| `KEYS_DATA_TOKEN`                                                                                                                     | the same for every role that reads users: opens the keys of user records and nothing else                                                                                                                                                                                    |
| `MONGODB_URI`                                                                                                                         | never empty: production refuses a URI without credentials                                                                                                                                                                                                                    |
| `REDIS_PASSWORD`, `REDIS_STATE_PASSWORD`, `REDIS_CACHE_PASSWORD`, `CLICKHOUSE_PASSWORD`                                               | no password (an empty per-role Redis password means `REDIS_PASSWORD`)                                                                                                                                                                                                        |
| `POSTGRES_PASSWORD`                                                                                                                   | no password                                                                                                                                                                                                                                                                  |
| `TEMPORAL_API_KEY`                                                                                                                    | Temporal without an API key; Temporal Cloud needs one                                                                                                                                                                                                                        |
| `NEO4J_PASSWORD`                                                                                                                      | read only with `components/neo4j`, and then never empty: at least 8 characters                                                                                                                                                                                               |
| `MIGRATE_MONGODB_URI`, `MIGRATE_POSTGRES_USER`, `MIGRATE_POSTGRES_PASSWORD`, `MIGRATE_CLICKHOUSE_USER`, `MIGRATE_CLICKHOUSE_PASSWORD` | that store is off; never empty for one that is on: the accounts of the migrations ([Before a rollout](#before-a-rollout))                                                                                                                                                    |
| `BACKUP_CLICKHOUSE_USER`, `BACKUP_CLICKHOUSE_PASSWORD`                                                                                | ClickHouse is off; otherwise the account of its nightly backup ([Backups](#nightly-off-site-backup))                                                                                                                                                                         |
| `DRILL_S3_ACCESS_KEY_ID`, `DRILL_S3_SECRET_ACCESS_KEY`                                                                                | never empty: read and list on the backup bucket, for the [restore drill](#restore-drill)                                                                                                                                                                                     |
| `BACKUP_S3_BUCKET`, `BACKUP_S3_REGION`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`, `BACKUP_S3_ENDPOINT`                | the endpoint: AWS S3; the others are never empty: where the nightly backup goes ([Backups](#nightly-off-site-backup))                                                                                                                                                        |
| `BACKUP_POSTGRES_USER`, `BACKUP_POSTGRES_PASSWORD`                                                                                    | PostgreSQL is off; otherwise the account of the nightly dump ([Backups](#nightly-off-site-backup))                                                                                                                                                                           |
| `BACKUP_OBJECTS_ACCESS_KEY`, `BACKUP_OBJECTS_SECRET_KEY`                                                                              | object storage is off; otherwise a key that reads the uploads bucket, for the nightly copy ([Backups](#nightly-off-site-backup))                                                                                                                                             |
| `API_KEY_SEAL_KEY`                                                                                                                    | never empty in the public and admin roles: encrypts partner API key secrets in the registry (32 bytes, base64url)                                                                                                                                                            |
| `API_KEY_SEAL_KEY_PREVIOUS`                                                                                                           | no rotation in progress                                                                                                                                                                                                                                                      |
| `USER_DATA_KEY`                                                                                                                       | never empty in the public, admin, internal and worker roles: encrypts the names, emails and ages of users (32 bytes, base64url)                                                                                                                                              |
| `USER_DATA_KEY_PREVIOUS`                                                                                                              | no rotation in progress                                                                                                                                                                                                                                                      |
| `SERVICE_TOKEN`                                                                                                                       | backend-internal refuses to start unless `SERVICE_CALLER_TOKENS` names callers; in production it needs them anyway                                                                                                                                                           |
| `SERVICE_CALLER_TOKENS`                                                                                                               | one token, tenant list and method list per internal caller (`{"<caller>": {"token": "...", "tenants": ["<tenant>"], "methods": ["<service>/*"]}}`, [api-conventions.md](api-conventions.md)); empty: `SERVICE_TOKEN` is the single caller `shared`, which production refuses |
| `LOG_HASH_KEY`                                                                                                                        | never empty in production: the key of the email hashes in logs (at least 32 characters). A new key changes every hash from then on, so a search spans one key                                                                                                                |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`                                                | that OAuth provider stays unconfigured                                                                                                                                                                                                                                       |
| `TURNSTILE_SECRET_KEY`                                                                                                                | only with `HUMAN_CHECK_ADAPTER=turnstile`: the public role does not start without it                                                                                                                                                                                         |
| `SMTP_USER`, `SMTP_PASS`                                                                                                              | unauthenticated SMTP                                                                                                                                                                                                                                                         |
| `HARBOR_TRACK_API_KEY_ID`, `HARBOR_TRACK_API_SECRET`                                                                                  | the site's poll is closed: harbor's `TRACK_API_KEY_ID` and `TRACK_API_SECRET`                                                                                                                                                                                                |

Every mapped property must exist at the Vault path, empty or not: one missing
property fails the whole sync and leaves the previous Secret in place (on the
first sync, no Secret exists and the pods do not start). The OAuth callback
URLs and `OAUTH_TENANT_ID` are not secret and live in the ConfigMap; a
callback URL is never set empty, because an empty value replaces the backend's
default instead of falling back to it.

1. Install ESO (serving `external-secrets.io/v1`; check with
   `kubectl api-versions | grep external-secrets`) and Stakater Reloader:
   ```bash
   helm repo add external-secrets https://charts.external-secrets.io
   helm upgrade --install external-secrets external-secrets/external-secrets --version 3.0.0 -n external-secrets --create-namespace
   helm repo add stakater https://stakater.github.io/stakater-charts
   helm upgrade --install reloader stakater/reloader --version 2.2.21 -n reloader --create-namespace
   ```
2. Write every key in the table to Vault: `vault kv put secret/tropis JWT_PRIVATE_KEY=... API_KEY_SEAL_KEY=... USER_DATA_KEY=... ...` (staging: `secret/tropis-staging`).
3. Enable Kubernetes auth and bind the role to the `vault-eso` account, with the read-only `tropis-app` policy (`infra/vault/policy.hcl` shows the commands; staging gets its own policy for `secret/data/tropis-staging` and role `tropis-staging-eso`).
4. Set the Vault address in `components/external-secrets/external-secret.yaml`; a Vault certificate from a private CA goes in the `SecretStore`'s `caProvider`.
5. Apply the overlay, then verify: `kubectl -n tropis get externalsecret` reports `SecretSynced` for each.

### MongoDB authentication

`MONGODB_URI` is in the Secrets, not the ConfigMap, because it carries the
credentials: `mongodb://<user>:<password>@<host>,<host>,<host>/tropis?replicaSet=<set>`
(a password with `@`, `:` or `/` is percent-encoded), or a passwordless
mechanism (`authMechanism=MONGODB-X509`, `MONGODB-AWS` or `MONGODB-OIDC`). With
`NODE_ENV=production` the backend refuses to start on a URI that has neither,
because a Mongo with authentication off lets anything that reaches its port
read and write every tenant's data. Only the dev overlays, with
`ALLOW_DEV_SECRETS=true`, accept one without.

Turning authentication on for a Mongo that runs without it, with no downtime:

1. Create the application user while authentication is still off (it is
   enforced only from step 3): `db.getSiblingDB('admin').createUser({user:
'tropis-app', pwd: '<generated>', roles: [{role: 'readWrite', db: 'tropis'}]})`.
   The nightly backup uses the same URI (`readWrite` on the database covers
   `mongodump` of it); the migrations have theirs, `MIGRATE_MONGODB_URI`.
2. Write the URI with the credentials to Vault (`MONGODB_URI` at the
   environment's path) and let ESO sync it; Reloader restarts the backend
   Deployments on the new Secret, which keep working against the open Mongo.
   Check every pod restarted (`kubectl -n tropis get pods`) and that the
   backup job's Secret (`backup-stores-secret`) has it too.
3. Turn authentication on: a replica set needs `security.keyFile` (or x.509)
   for its members as well as `security.authorization: enabled`, set member by
   member, secondaries first, then step the primary down
   (`rs.stepDown()`) and restart it. Atlas has authentication on from the start.
4. Verify that an unauthenticated connection is refused:
   `mongosh 'mongodb://<host>/tropis' --eval 'db.users.findOne()'` fails with
   `requires authentication`.

Rolling back: step 3 is undone by turning authorization off again; the URI
with credentials keeps working against an open Mongo.

Enabling Elasticsearch or object storage adds their credentials (`ELASTICSEARCH_PASSWORD`,
`S3_ACCESS_KEY`, `S3_SECRET_KEY`) to the Secrets of the roles that use them, in
both `overlays/dev/secret.yaml` and `components/external-secrets` (search:
admin and worker; objects: public, admin and worker). The Elasticsearch user
needs a role with `monitor` on the cluster and `read`, `write` and `manage` on
`users*`: the backend creates an index per version of the mapping and moves the
alias `users` between them.

Enabling the export of the metrics (`WAREHOUSE_ADAPTER=trino`, and object storage
for its files) needs `TRINO_URL=http://trino.tropis-data:8080` and the network
opened on both sides, for the worker alone: egress to port 8080 of the namespace
`tropis-data`, and there an ingress rule on `trino`
(`data/k8s/base/networkpolicy.yaml`). Port 8080 asks for no password, so whoever
reaches it can read every tenant: the rule names the worker and nobody else. The
backend's own name there, `tropis`, may read `lake.gold` and no more. The link an admin gets leads to `S3_ENDPOINT`, which their
browser must reach.

### Pulsar access

Consumers believe the tenant an event names, so whoever may publish one can act
in any tenant's name. The broker therefore lets in only who has a token, and
each role may do only what `infra/pulsar/access.txt` says: the public API can
add tracking batches, and can neither read an event nor publish another. With
`NODE_ENV=production` the backend refuses to start without a `PULSAR_TOKEN`
(only `ALLOW_DEV_SECRETS=true` accepts a broker that asks for none, as the local
one does).

1. Create the key pair that signs the tokens. The private key stays with
   whoever issues tokens; brokers need only the public one:
   `pulsar tokens create-key-pair --output-private-key private.key --output-public-key public.key`.
2. Set the broker as in `infra/pulsar/broker-auth.env`, with `tokenPublicKey`
   and a superuser token for the brokers themselves. On a cluster that is in
   use, issue every client its token first: a broker without authentication
   ignores them.
3. Create the namespace and the rights, as the superuser:
   `infra/pulsar/setup.sh tropis/prod`. Run it again after each change of
   `access.txt`; it also takes back what is no longer there.
4. Issue one token per role, named `<tenant>-<namespace>-<role>`, and put it in
   Vault as `PULSAR_PUBLIC_TOKEN`, `PULSAR_ADMIN_TOKEN` and `PULSAR_WORKER_TOKEN`.
   The Flink job reads `tropis-prod-flink`'s from the JobManager's
   `PULSAR_TOKEN`:

   ```bash
   pulsar tokens create --private-key file:///keys/private.key \
     --subject tropis-prod-worker --expiry-time 120d | infra/vault/rotate.sh PULSAR_WORKER_TOKEN
   ```

   Old and new tokens work side by side until they expire, so a rotation is
   this one command. A leaked token works until then: to stop it at once,
   replace the key pair and every token.

5. Use `pulsar+ssl://` in `PULSAR_SERVICE_URL` wherever the traffic leaves the
   cluster: a token on a plain connection can be read on the way.

An expired token or a missing right is an outage, not a bad message: the outbox
keeps its events and sends them once the role may again, and `/readyz` fails.

### Vault from the backend itself

In production the static secrets reach the backend one way only: External
Secrets Operator writes them into each role's Secret, and the pods read them from
the environment (`SECRETS_ADAPTER=env`, the default). The backend reads Vault
itself only with `SECRETS_ADAPTER=vault` and `VAULT_ADDR`, and then
`VaultSecretsAdapter` (`infrastructure/secrets/adapters/vault/`) handles token
renewal and dynamic PostgreSQL credentials; how it behaves is in
[architecture.md](architecture.md#how-the-backend-uses-vault). Nothing in the
cluster gives a pod Vault credentials yet: to use dynamic
credentials in production, give the backend a Vault Kubernetes-auth
role (as ESO has) rather than an AppRole secret-id stored somewhere.

In development, `SECRETS_ADAPTER=vault` also merges the KV secrets into the
environment before config validation (`roles/shared/validated-config.ts`),
filling only keys the environment does not set; precedence is environment,
then Vault, then the schema default. Production skips that merge, so a static
secret has one source and one place to rotate it.

Dynamic PostgreSQL credentials come from the Vault role `tropis-app`
(`infra/vault/init.sh`). Its creation statements create each user
`NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE` and
`GRANT tropis_tenant_scope TO "{{name}}"`, because row-level security only
holds for a role that cannot bypass it, and `RelationalPort.withTenant()`
must be able to `SET ROLE tropis_tenant_scope`; the revocation statements
revoke those grants before dropping the user. The connection user Vault is
configured with (`database/config/tropis-postgres`) must be able to create
roles and hold `tropis_tenant_scope` `WITH ADMIN OPTION` (PostgreSQL 16 lets a
`CREATEROLE` user grant only roles it administers); it is never the user the
backend runs as.

Run Vault in production mode with HA and auto-unseal: dev mode, which Compose
uses (root token `dev-root-token`), is in-memory and unsealed, so a restart
loses every secret.

### Rotation

How old each key may get and who replaces it:
`infra/k8s/components/external-secrets/rotation.txt`. A job compares that with
the date of the last change every day, and the alert `SecretsTooOld` fires when
one is overdue. Vault keeps the dates as metadata beside the values, so replace
a key with the script, which writes both:

```bash
openssl rand -base64 32 | infra/vault/rotate.sh SERVICE_TOKEN   # VAULT_PATH=secret/tropis-staging for staging
infra/vault/rotate.sh --date-only TURNSTILE_SECRET_KEY unused   # a feature that is off
```

On a new environment, give every key its date once
(`rotate.sh --date-only <KEY>`): one without a date counts as overdue.

A key with one value at a time (a store's password, a provider's secret) is
changed where it is checked first. For a store: add a second user, put it in
Vault, wait for the pods to restart on it, remove the old user. The keys below
accept two values at once instead.

**`JWT_PRIVATE_KEY`** signs access tokens; everything else verifies them with
`JWT_PUBLIC_KEYS`. A token names its key (`kid`, the key's fingerprint), so two
keys can be valid at once and a rotation signs nobody out. Take the new pair
from `make auth-keys`, then, one rollout each:

1. **Announce**: add the new public key to `JWT_PUBLIC_KEYS`, next to the old
   one. Wait 5 minutes after the rollout (the JWKS cache lifetime), for
   verifiers outside the cluster.
2. **Switch**: replace `JWT_PRIVATE_KEY`. New tokens carry the new key.
3. **Retire**: once `JWT_EXPIRES_IN` has passed, remove the old public key.

A leaked private key skips to a single rollout with only the new pair: every
access token stops at once and clients refresh.

**`AUTH_HMAC_KEY`** protects refresh tokens and the OAuth state. Move the
current value to `AUTH_HMAC_KEY_PREVIOUS` and set a new one in the same
rollout; tokens made with either are accepted. Empty the previous one after the
refresh token lifetime (7 days). Changing it without the previous value signs
everyone out.

```bash
vault kv patch secret/tropis JWT_PUBLIC_KEYS=<old>,<new>
kubectl -n tropis annotate externalsecret --all force-sync=$(date +%s) --overwrite
kubectl -n tropis rollout restart deployment -l component=backend
kubectl -n tropis rollout restart deployment keys   # with components/keys
```

`kv patch` changes one field; `kv put` replaces the whole secret. Env vars are
read at pod start, so the restart is required after ESO updates the Secret.

**`NEO4J_PASSWORD`**: the backend signs in as the one user `neo4j`, and Neo4j
reads the variable only at its first start. Change it in the database, then in Vault
in the same minute; until the pods have restarted, the events wait and the
console's view fails.

```bash
kubectl -n tropis exec -it neo4j-0 -- cypher-shell -u neo4j -d system \
  "ALTER CURRENT USER SET PASSWORD FROM '<old>' TO '<new>'"
```

**`API_KEY_SEAL_KEY`** encrypts the partner API key secrets in the registry.
Move the current value to `API_KEY_SEAL_KEY_PREVIOUS` and set a new one in the
same rollout: new secrets are sealed with the new key, existing ones open with
either. A record is not re-sealed, so keep the previous value until every key
issued before the rotation was rotated or revoked; dropping it earlier answers
those partners `API_KEY_UNKNOWN`. If it leaks together with a copy of the
database, rotate every partner key. The same key wraps the per-person keys
of the points ledger's notes; those are wrapped anew when next read, so while
the previous value is still needed for a partner it also serves them. Before
dropping it, open the Points page of whoever has notes, or accept that the
notes not read since are lost (the balances are not: they are not encrypted).
Rotating one partner's key needs no rollout
([api-conventions.md](api-conventions.md#api-keys)).

**`USER_DATA_KEY`** wraps the key of each user record, and one key per tenant
that users are found by their email with. Move the current value to
`USER_DATA_KEY_PREVIOUS` and set a new one in the same rollout. A key is
wrapped anew when it is next used; this reaches all the others, after which the
previous key can be emptied (without `--confirm` it only counts the users still
unencrypted and the tenants' keys still to be wrapped anew):

```bash
MONGODB_URI='<uri>' USER_DATA_KEY=<new> USER_DATA_KEY_PREVIOUS=<old> \
  pnpm --filter @tropis/backend users:reseal --confirm
```

**Losing `USER_DATA_KEY` loses every name, email and age**, and with them every
sign-in; a database backup does not hold it. Keep a copy apart from both Vault
and the backups. If it leaks together with a copy of the database, those
records count as read: rotating protects only what is written from then on.

**Vault**:

- AppRole secret-ids: set `secret_id_ttl`, issue new ones with `vault write -f auth/approle/role/tropis-app/secret-id`, and destroy old ones with `vault write auth/approle/role/tropis-app/secret-id-accessor/destroy secret_id_accessor=<accessor>`.
- Root token: revoke it after setup (`vault token revoke <root>`); regenerate only with `vault operator generate-root` and an unseal-key quorum.
- Unseal keys: rekey periodically and after an operator leaves (`vault operator rekey`).

### Mutual TLS

Optional, off until an overlay lists `components/mtls`. The backend then shows a
certificate of its own to every store that speaks TLS, and its internal RPC
listener, like the keys service, takes calls over TLS only, from callers with a
certificate of the same CA. The passwords and the service tokens stay: a stolen
one is no use without the certificate.

`MTLS_DIR` switches it on in the backend: a directory with `tls.crt`, `tls.key` and
`ca.crt`, as cert-manager writes them. Without it nothing changes.

1. cert-manager, then the CA, once per cluster:
   `kubectl apply -f infra/k8s/cluster/internal-ca.yaml`.
2. Give every store a certificate of the issuer `tropis-internal`, turn its TLS on
   and let it ask for the client's (PostgreSQL `ssl_ca_file` and `clientcert=verify-full`
   in `pg_hba.conf`, MongoDB `net.tls.CAFile`, Redis `tls-auth-clients yes`,
   ClickHouse `verificationMode strict`, Elasticsearch
   `xpack.security.http.ssl.client_authentication: required`, Pulsar
   `tlsRequireTrustedClientCertOnConnect`, Temporal `requireClientAuth`). A store that
   takes the user from the certificate finds `tropis_app`, `tropis_migrate` for the
   migrations and `tropis_backup` for the nightly backup.
3. In the overlay, `components: [../../components/mtls]` and the TLS addresses:
   `REDIS_TLS=true`, `POSTGRES_SSL=true`, `TEMPORAL_TLS=true`,
   `CLICKHOUSE_HOST=https://…`, `ELASTICSEARCH_NODE=https://…`,
   `PULSAR_SERVICE_URL=pulsar+ssl://…`, and `tls=true` in `MONGODB_URI`.
4. Give each service that calls the internal tier a `Certificate` like the ones in
   `components/mtls/certificates.yaml`; it checks the name `backend-internal-svc`.

With `MTLS_DIR`, a store's certificate must come from that CA; Redis, PostgreSQL and
Temporal can name another in `REDIS_TLS_CA`, `POSTGRES_SSL_CA`, `TEMPORAL_TLS_CA`, for a
managed one. Certificates last 90 days and are renewed after 60; Reloader restarts
the pods on the new ones. Not covered: S3 and Neo4j, which know a client by its
keys and password. The clients that are not the backend's show no certificate either: the
exporters of the monitoring, and of the data platform Trino, Spark, Superset, Flink
and Debezium. Where those run, ask the store for a certificate without
insisting (MongoDB `allowConnectionsWithoutCertificates`, ClickHouse
`verificationMode relaxed`, Pulsar without `tlsRequireTrustedClientCertOnConnect`),
or give each of them one first. The operators' scripts (`users:reseal`, `contract:*`)
read `MTLS_DIR` like the backend.

## Production configuration

Local defaults are for development only. Before production:

| Item                                                  | Local                                                         | Production                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `NODE_ENV`                                            | `development`                                                 | `production`: disables Swagger (`/api/docs`) and switches Pino from pretty to JSON logs; Bull Board is never served by a deployed role                                                                                                                                                                                   |
| `JWT_PRIVATE_KEY`, `JWT_PUBLIC_KEYS`, `AUTH_HMAC_KEY` | dev values in `.env.example`                                  | A set per environment from `make auth-keys`, in Vault                                                                                                                                                                                                                                                                    |
| `CORS_ORIGIN`                                         | `http://localhost:5173`                                       | Comma-separated web origins; the first is used for OAuth redirects. Native origins are always appended ([Native origins and CORS](#native-origins-and-cors))                                                                                                                                                             |
| MongoDB                                               | Single-node replica set                                       | 3-node replica set or Atlas ([Production MongoDB](#production-mongodb))                                                                                                                                                                                                                                                  |
| Redis                                                 | No password                                                   | `REDIS_TLS=true` with `REDIS_USERNAME` (an ACL user) and `REDIS_PASSWORD`; the certificate is always verified, against `REDIS_TLS_CA` (PEM) when set. The job queues use the same settings                                                                                                                               |
| Redis, state and cache apart                          | one instance for both                                         | `REDIS_STATE_HOST` and `REDIS_CACHE_HOST`. Where an instance differs in more than its host: `REDIS_STATE_PORT`, `REDIS_STATE_USERNAME`, `REDIS_STATE_PASSWORD`, `REDIS_STATE_TLS`, and the same five as `REDIS_CACHE_*`. One left unset or empty takes the `REDIS_*` value; `REDIS_TLS_CA` is for both ([Redis](#redis)) |
| PostgreSQL                                            | `POSTGRES_SSL=false`                                          | `POSTGRES_SSL=true`. The driver then uses TLS and always verifies the server certificate, against `POSTGRES_SSL_CA` (PEM) when set or the system roots otherwise. Migrations own the schema                                                                                                                              |
| Temporal                                              | `TEMPORAL_TLS=false`                                          | `TEMPORAL_TLS=true`, verified against `TEMPORAL_TLS_CA` (PEM) when set; `TEMPORAL_API_KEY` for Temporal Cloud (refused without TLS)                                                                                                                                                                                      |
| ClickHouse tenant fence                               | Migration `0006-tenant-row-policies` (`make migrate`)         | The same, by the `backend-migrate` Job, whose account needs `CREATE ROW POLICY`; the backend's own user needs no such grant                                                                                                                                                                                              |
| ClickHouse account                                    | `tropis_app` without a password (`infra/clickhouse/init.sql`) | `tropis_app` with one, in the role `tropis_backend`: it can add to the audit log and read it, not change it ([Before a rollout](#before-a-rollout))                                                                                                                                                                      |
| Certificates for both sides                           | none                                                          | [Mutual TLS](#mutual-tls)                                                                                                                                                                                                                                                                                                |
| Object storage                                        | SeaweedFS (`S3_USE_SSL=false`)                                | A managed S3 service (AWS S3, Cloudflare R2, GCS in S3 mode) through the same S3-protocol adapter (`OBJECTS_ADAPTER=s3`, `S3_ENDPOINT` set to the provider, `S3_USE_SSL=true`). No SeaweedFS server runs in production                                                                                                   |
| SMTP                                                  | Mailpit                                                       | A real provider via `SMTP_HOST`/`SMTP_PORT`/`SMTP_USER`/`SMTP_PASS`/`SMTP_FROM`                                                                                                                                                                                                                                          |
| Vault                                                 | Dev mode                                                      | Production mode, HA, auto-unseal                                                                                                                                                                                                                                                                                         |
| gRPC reflection                                       | Auto-enabled outside production                               | Off unless `GRPC_REFLECTION=true`; leave it unset (reflection exposes the full schema)                                                                                                                                                                                                                                   |
| Logs                                                  | Pino pretty-print                                             | JSON to stdout; the OTel collector agents (a DaemonSet) ship them to Loki ([Observability in Kubernetes](#observability-in-kubernetes))                                                                                                                                                                                  |
| Traces                                                | Jaeger via the OTel collector                                 | OTLP to the collector gateway (`otel-gateway.monitoring`), which hands them to the sampler (`otel-sampler`) and that to Tempo                                                                                                                                                                                            |
| Metrics, alerts                                       | Prometheus on `infra/prometheus/prometheus.yml`               | Prometheus and Alertmanager in `monitoring`, on `infra/prometheus/prometheus-k8s.yml` and the rule files beside it (installed by `infra/k8s/monitoring/install.sh`)                                                                                                                                                      |

The base ConfigMap (`backend-config`, generated from `infra/k8s/base/backend/config.env` with a content-hash name, so a changed value rolls the pods and going back brings the old one back) sets `PORT`,
`RPC_PUBLIC_PORT`, `RPC_ADMIN_PORT`, `RPC_INTERNAL_PORT`, `OPS_PORT`, `NODE_ENV`, `LOG_LEVEL`,
`CORS_ORIGIN`, `KEYSPACE_ENV`, the OAuth callback URLs, `REDIS_HOST`/`REDIS_PORT`, `CLICKHOUSE_*`,
`PULSAR_SERVICE_URL`/`PULSAR_NAMESPACE`, `TEMPORAL_ADDRESS`/`TEMPORAL_NAMESPACE`,
`SMTP_HOST`/`SMTP_PORT`/`SMTP_FROM` and `OTEL_*`, pointing at placeholder in-cluster names
(`redis-svc`, `smtp-svc`, ...; `MONGODB_URI` is in the Secrets,
[MongoDB authentication](#mongodb-authentication)). It also selects every
adapter explicitly: `MESSAGING_ADAPTER=pulsar`, the Redis-backed ports on `redis`,
`OLAP_ADAPTER=clickhouse`, `WORKFLOW_ADAPTER=temporal`, `MAIL_ADAPTER=smtp`,
`FLAGS_ADAPTER=flagd`, `STREAM_ENGINE=node`, `KEYS_ADAPTER=local`, `SECRETS_ADAPTER=env`, and
`VECTOR_ADAPTER`, `SEARCH_ADAPTER`, `OBJECTS_ADAPTER`, `WAREHOUSE_ADAPTER` and
`GRAPH_ADAPTER` on `disabled`, so a deployment runs exactly the capabilities it names and enables
the others on purpose. Any
key it does not set falls back to its default in `apps/backend/src/config/env/`.
An address or a credential that a chosen adapter needs has a default in
development and test only: elsewhere a role without it does not start and names
the key, so no pod looks for its database on `localhost`. Add the real endpoints for PostgreSQL (`POSTGRES_*`),
Elasticsearch (`ELASTICSEARCH_NODE`), S3 (`S3_ENDPOINT`, `S3_PORT`,
`S3_USE_SSL`, `S3_BUCKET`) and Aerospike (`AEROSPIKE_HOSTS`, a
`host:port[,host:port]` list) when their adapters are switched on, the real
SMTP endpoint, `OAUTH_TENANT_ID` when OAuth is configured, and,
when `SECRETS_ADAPTER=vault`, `VAULT_ADDR`. A required dependency of a role
(`READINESS_PROBES`) that is unreachable keeps its pods unready; any other is
reported as `degraded`. `infra/k8s/overlays/local-kind/config.env` shows the
shape against the Compose datastores. Its credentials are the committed dev values;
it names no bucket (the default is `app-uploads`) and no Aerospike. `SERVICE_VERSION` (the release
tag, reported in logs, traces and metrics) is set by the deploy workflows, and
`KEYSPACE_ENV` per overlay ([Overlays](#overlays)).
Which managed services can replace each component is in
[tech-decisions.md](tech-decisions.md#vendor-swap-matrix).

### Redis

The backend opens two Redis connections (`infrastructure/connections/redis/redis.constants.ts`); each `REDIS_STATE_*` /
`REDIS_CACHE_*` key left unset (or empty) takes the `REDIS_*` value, so one
instance can serve both where losing state is acceptable (development, a
throwaway staging).

| Role  | Holds                                                                                        | Production server settings                                                                                                                                    |
| ----- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| state | token revocations, refresh sessions, locks, dedup claims, rate-limit counters, BullMQ queues | its own instance; `maxmemory-policy noeviction`; `appendonly yes` + `appendfsync everysec`; a replica with automatic failover (Sentinel or a managed service) |
| cache | the read cache, realtime feeds and presence                                                  | `maxmemory-policy allkeys-lru`; no persistence                                                                                                                |

Why state is strict: a lost key changes behaviour. An evicted or
restart-lost revocation makes a revoked token work again, a lost lockout
counter resets a brute-force limit, a lost queue entry drops a job. With
`NODE_ENV=production` the backend refuses to start when the state Redis may
evict, logs `redis.state-not-persisted` (error) when `appendonly` is `no`, and
`redis.state-shares-cache` (warning) when both roles name one host:port.
Watch the state instance's memory: under `noeviction` a full Redis refuses
writes (sign-ins, job enqueues) rather than drop state.

Sizing: state holds small keys with TTLs (a revocation lives as long as the
token it revokes), so it stays small; the cache takes what memory it is given.

### Neo4j

Only for the membership graph, the console's "Who invited whom", and in no
overlay. To switch it on, add `../../components/neo4j` to the overlay's
`components:`, after `external-secrets`. The component runs one Neo4j Community
instance on a 10 GiB volume, lets only backend-worker, backend-admin and
backend-migrate reach it, and points them at it.

1. Write `NEO4J_PASSWORD` to Vault with its date
   (`openssl rand -hex 32 | infra/vault/rotate.sh NEO4J_PASSWORD`). An
   environment without Neo4j gives it the date `unused`, once
   (`infra/vault/rotate.sh --date-only NEO4J_PASSWORD unused`).
2. Deploy: Neo4j first, then backend-migrate, which creates its constraints.
3. Fill it from MongoDB:
   `make projection-rebuild PROJECTION=membership-graph`. New users arrive
   by themselves.

There is no backup, because nothing in it is only there. If the volume is
lost, delete the StatefulSet's claim (`data-neo4j-0`) and its pod, then run
backend-migrate and the rebuild again. While Neo4j is down that one view of the
console fails and the worker's events for it wait in Pulsar.

To switch it off, take the component out of the overlay, then delete the
StatefulSet, the claim and the subscription `membership-graph-sub`, which would
otherwise keep every user event.

For a managed Neo4j (Aura) leave the component out and set `GRAPH_ADAPTER`,
`NEO4J_URI` (`neo4j+s://…`) and `NEO4J_USER` in the overlay, with
`NEO4J_PASSWORD` in the Secrets of the three roles. What it costs to run:
[tech-decisions.md](tech-decisions.md#neo4j-relationship-graph).

### Cluster and add-on upgrades

Everything the cluster runs besides the release is pinned, so an install a
year from now gets what was tested, and an upgrade is a change someone makes
on purpose.

| Component                         | Pinned where                                                                                                          | Current                                                                              |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Kubernetes                        | the provider's cluster version                                                                                        | ≥ 1.30 required with `components/keys` (its `preStop` is the kubelet `sleep` action) |
| External Secrets Operator         | `--version` in [Secrets in production](#external-secrets-operator--vault)                                             | chart 3.0.0 (API `external-secrets.io/v1`)                                           |
| Stakater Reloader                 | the same                                                                                                              | chart 2.2.21                                                                         |
| cert-manager                      | `--version` below (it issues the TLS certificates: `letsencrypt-prod` for the public hosts, `tropis-internal` inside) | v1.22.0                                                                              |
| KEDA                              | the same                                                                                                              | v2.21.2                                                                              |
| Argo Rollouts                     | the same                                                                                                              | v1.11.0                                                                              |
| Kyverno                           | the same                                                                                                              | v1.20.0                                                                              |
| Argo CD                           | `infra/argocd/README.md`                                                                                              | v3.6.7                                                                               |
| Flink Kubernetes Operator         | `infra/argocd/data-platform.yaml` and `infra/kind/kind.sh`                                                            | 1.16.1                                                                               |
| Observability stack               | `infra/k8s/monitoring/Chart.yaml` (a newer chart: an issue every week, [Dependabot](../CONTRIBUTING.md#dependabot))   | see the file                                                                         |
| Datastore operators / managed DBs | the provider                                                                                                          | per store                                                                            |

cert-manager, with its CRDs:

```bash
helm repo add jetstack https://charts.jetstack.io
helm upgrade --install cert-manager jetstack/cert-manager --version v1.22.0 \
  -n cert-manager --create-namespace --set crds.enabled=true \
  --set config.apiVersion=controller.config.cert-manager.io/v1alpha1 \
  --set config.kind=ControllerConfiguration --set config.enableGatewayAPI=true
```

KEDA, with its CRDs (before the overlays, which hold a `ScaledObject`):

```bash
kubectl apply --server-side \
  -f https://github.com/kedacore/keda/releases/download/v2.21.2/keda-2.21.2.yaml
```

Argo Rollouts, for the [canary](#canary):

```bash
kubectl create namespace argo-rollouts
kubectl -n argo-rollouts apply --server-side \
  -f https://github.com/argoproj/argo-rollouts/releases/download/v1.11.0/install.yaml
```

Policy:

- **Kubernetes**: stay within the two newest minor versions the provider
  supports. A minor version is supported about 14 months and a new one comes
  about every 4, so this is one upgrade every 4 to 6 months; never let the
  cluster reach end of support (providers then upgrade it on their schedule,
  not ours). Before each upgrade, list the APIs the manifests use that the
  target version removes (`pluto detect-files -d infra/k8s` on the rendered
  overlays, or the provider's deprecation report), and fix them first.
- **Add-ons**: review their releases monthly; take security releases within
  a week, others with the next Kubernetes upgrade. Read the upgrade notes for
  CRD changes: ESO, cert-manager and the Gateway API move CRD versions, and a
  CRD upgrade is applied before the controller.
- **Order**, every time: staging, a week of normal traffic and the alerts
  quiet, then production. One component per change, so a regression has one
  suspect.
- **Rollback**: a Helm release goes back with `helm rollback <release>`; a
  control-plane upgrade does not go back, which is why staging goes first and
  the deprecated-API list is cleared before it.
- After each upgrade, update the table above.

### Observability in Kubernetes

The repository ships no observability backend as manifests; it pins one as
Helm releases (self-hosted LGTM) in `infra/k8s/monitoring/`:
`install.sh` installs or upgrades them in the `monitoring` namespace at the
versions of `Chart.yaml`, with `values/<release>.yaml`. CI renders every release
(`TEMPLATE=<dir> install.sh`), so a values change that a chart rejects fails
there.

| Release                                                                 | Chart                                  | Role                                                                                                                                                                                                                                                         | Kept           |
| ----------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------- |
| `prometheus`                                                            | prometheus-community/prometheus        | Prometheus (config and rules from `infra/prometheus/`), Alertmanager (Slack), kube-state-metrics, and a Pushgateway for the restore drill                                                                                                                    | 15 days, 40 GB |
| `loki`                                                                  | grafana-community/loki (single binary) | logs, from the agents over OTLP, stored in an S3 bucket                                                                                                                                                                                                      | 30 days        |
| `tempo`                                                                 | grafana-community/tempo                | traces, from the gateway                                                                                                                                                                                                                                     | 7 days         |
| `grafana`                                                               | grafana-community/grafana              | Prometheus, Loki and Tempo provisioned and linked (a log's `trace_id` opens its trace and back), and the dashboards of `infra/grafana/dashboards/` that read Prometheus, **Cost** among them (`tracking-analytics` reads ClickHouse and is for Compose only) | n/a            |
| `otel-agent`                                                            | open-telemetry/opentelemetry-collector | DaemonSet: the containers' stdout in the `tropis*` namespaces → Loki; JSON fields become attributes, `trace_id` and `level` the record's trace and severity                                                                                                  | n/a            |
| `otel-gateway`                                                          | open-telemetry/opentelemetry-collector | Deployment (2 replicas): the backend's and the browsers' OTLP traces → `otel-sampler` and the browsers' errors → Loki, tagged with pod and Deployment                                                                                                        | n/a            |
| `otel-sampler`                                                          | open-telemetry/opentelemetry-collector | StatefulSet (2 replicas): keeps the failed and the slow traces and 5 % of the rest → Tempo; all spans of a trace reach the same replica                                                                                                                      | n/a            |
| `mongodb-exporter`, `redis-{state,cache}-exporter`, `blackbox-exporter` | prometheus-community                   | datastore metrics and the outside view of the public endpoints, for `alerts-k8s.yml`                                                                                                                                                                         | n/a            |
| `postgres-exporter`, `elasticsearch-exporter`                           | prometheus-community                   | the same for the two optional stores; installed once their Secret exists                                                                                                                                                                                     | n/a            |
| `opencost`                                                              | opencost/opencost                      | what each pod's requests cost, from the prices in its values, for the dashboard **Cost** ([Capacity and cost](#capacity-and-cost))                                                                                                                           | n/a            |

Loki, Tempo and Grafana come from the community charts: `grafana/loki` is
maintained for Grafana Enterprise Logs only since March 2026, and
`grafana/tempo` and `grafana/grafana` are deprecated in their favour.

Before the first install, create in `monitoring` (from Vault, never from
git): `grafana-admin` (`admin-user`, `admin-password`), `alertmanager-slack`
(`url` for the channel, `page-url` for what wakes someone up), `loki-s3` (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`),
`mongodb-exporter` (`mongodb-uri`, a user with `clusterMonitor`) and
`redis-{state,cache}-exporter` (`password`); with those stores on,
`postgres-exporter` (`data-source-name`, a user in `pg_monitor`) and
`elasticsearch-exporter` (`username`, `password`, a user with `monitor`); replace the bucket and hosts
marked `# ← replace` in the values and in `prometheus-k8s.yml`. Then:

```bash
infra/k8s/monitoring/install.sh        # current kube context; re-run to upgrade
```

Where to look: Grafana's _Explore_. Logs:
`{k8s_namespace_name="tropis"} | level="error"`; a record's `trace_id` opens
the trace. What to do when an alert fires: [runbooks.md](runbooks.md).

#### Browser telemetry

The console sends its errors and call spans to `/otlp` on the API's host, the
public site its page loads, vitals and errors to `/otlp` on its own (HTTPRoute
`browser-otlp`), which the gateway forwards to a receiver of its
own on `otel-gateway` (4319). Nobody signs in to it, so it is held: 100
requests a second per Envoy replica, 256 KiB each, the origins of the console, the site and the native shells, and
only data that says it is from the console or the site. To turn it on, set
`VITE_OTLP_URL` in the overlay's `helm-config` (`https://api.yourdomain.com/otlp`),
`OTLP_BROWSER_URL` in its `harbor-config` (`https://yourdomain.com/otlp`) and the origins
in `values/otel-gateway.yaml`. The route tells the collector which environment
a browser belongs to, so staging does not count for production's
[service levels](runbooks.md#service-levels). Logs: `{service_name="tropis-helm"}`
and `{service_name="tropis-harbor"}`. The
stacks are minified. The site keeps no source maps; the console's are in no image,
and are rebuilt from the commit in `service_version`:

```bash
docker build -f apps/frontend/helm/Dockerfile --target sourcemaps --output maps .
pbpaste | make symbolicate MAPS=$PWD/maps
```

The native shells report through the web app: its errors as in a browser, and a
crash of the native code at the next start (`error_source="native"`). On Android
that is an uncaught exception with its stack, or, from Android 11, a fatal signal
with its number only; the store's console has its trace. On iOS it is what
MetricKit hands over, a line per frame as `<binary> <uuid> +0x<offset>`; with the
dSYM of that build `atos -offset` gives the name:

```bash
atos -arch arm64 -offset -o App.app.dSYM/Contents/Resources/DWARF/App 0x1f2c0
```

iOS hands a crash over after the next start (iOS 14: within a day), never in the
simulator. Not covered: an app the system ended for its memory or for not
answering.

### Production MongoDB

Compose runs a single-member replica set (`--replSet rs0`) so change streams
and transactions work in development. It has no redundancy. In production use
a 3-node replica set across zones with `majority` write concern (self-managed
or the MongoDB Kubernetes operator), or MongoDB Atlas, which includes backups,
point-in-time restore and failover.

## Horizontal scaling

Every role is stateless apart from the items below; prod runs backend-public
at 3 replicas and more and each worker profile at 2 and more under the HPAs.

| Concern                                                                        | Multi-replica behaviour                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Outbox relay                                                                   | Runs in every relay replica; a per-aggregate lease in MongoDB (45 s, renewed every 5 s while a publish is in flight) keeps each aggregate on one replica at a time and its events in order. Safe                                                                      |
| BullMQ jobs                                                                    | Workers claim jobs atomically in Redis. Safe to scale                                                                                                                                                                                                                 |
| Scheduled triggers                                                             | The scheduler only enqueues; job ids are per tick, so extra scheduler replicas enqueue each tick once                                                                                                                                                                 |
| Temporal worker                                                                | Runs in the worker's workflows profile (`WorkflowWorkerModule`), so workflow capacity scales with its replicas                                                                                                                                                        |
| Realtime connections                                                           | With `REALTIME_ADAPTER=redis` (the default) a publish from any process reaches the clients of every realtime replica, and a client that lands on another replica resumes there. The SDK uses Socket.IO's `websocket` transport only, so no sticky sessions are needed |
| Global rate limit                                                              | `@nestjs/throttler` counts through the `ratelimit` port in Redis, so `RATE_LIMIT_DEFAULT` / `RATE_LIMIT_AUTH` / `RATE_LIMIT_REFRESH` hold across every public replica. Safe                                                                                           |
| Tenant and API key quotas                                                      | Counted the same way (`RATE_LIMIT_TENANT`, `RATE_LIMIT_API_KEY`), one counter over HTTP and RPC. Safe                                                                                                                                                                 |
| Login lockout, sign-up limits, token blacklist, signing nonces, tenant records | Redis. Safe across replicas                                                                                                                                                                                                                                           |

## Rollback

### 1. Application

Going back is deploying the earlier release again, so its routes, limits,
policies and config return with its pods. The pipeline does it by itself when
a release does not roll out. For one that rolled out and turned out bad, run
the workflow by hand:

```bash
gh workflow run deploy-prod.yml -f version=v1.2.2   # still waits for the environment's reviewer
```

It goes in the opposite order (clients and public first, worker last), so no
new publisher outlives the consumers that understand it.

By hand, when GitHub does not answer: from a clone that may push to `deploy/prod`,

```bash
.github/scripts/promote.sh back prod       # the release before the last one, in the opposite order
```

Argo CD does the rest. A `kubectl rollout undo` does not last: self-heal puts back
what the branch says within minutes. Argo CD's own rollback button needs
automated sync off first, and the next deploy overwrites what it did.

An application rollback is only safe because of the next two rules.

### 2. Database: forward-compatible migrations only

<a id="migrations"></a>
A migration lives with the code that owns the table, in
`<owner>/migrations/{mongo,postgres,clickhouse}/`, and one command applies them
all (`make migrate`; in a cluster the `backend-migrate` Job). Each store records
what it has had, so a run applies only what is new
([development.md](development.md#migrations)).

A deploy goes forward only. Going back takes the application back and leaves
the schema, so a schema change that takes something away comes in two releases:

| Release | Name     | What it does                                                                      |
| ------- | -------- | --------------------------------------------------------------------------------- |
| N       | expand   | Adds the column, table or index. The code writes the old and the new              |
| N + 1   | contract | Once no pod of N − 1 is left and no rollback to it is wanted, removes the old one |

CI holds both halves. A migration that drops, renames or deletes must say why in
a `contract: …` or `by-hand: …` line, or a unit test fails. And when a pull request changes
a migration, the end-to-end job runs the **previous** version's backend tests on
the new schema: that is the state of a rollout halfway, and after a rollback.

### Search index versions

The user search index is `users_v<N>`, and `users` is an alias of the version
queries read. `USER_SEARCH_MAPPING`
(`apps/backend/src/foundation/user-directory/constants/user-directory.constants.ts`)
holds N and the fields. A new field needs nothing. A field whose type or
analyzer changes needs the next N, and one step after the rollout:

1. Deploy. The new pods create `users_v<N>` and write to it and to the version
   being served; queries stay on that one. The log warns `index-not-published`
   until step 2 is done.
2. When no pod of the release before is left (they do not write to the new
   version): `make projection-rebuild PROJECTION=user-search`, without `TENANT`.
   It writes every user of every tenant to the new version and then, in one
   step, points `users` at it and deletes the old one (`rebuild-all-done`).

A write that comes meanwhile is in both. A user who changes while they are
rebuilt is written again. The same two steps replace the plain `users` index of
an installation from before versions, which is served until then. A release
rolled back after step 2 goes on reading and writing `users`; if its own version
is to be served again, run step 2 on it.

### 3. Events

Event payloads are add-only and consumers tolerate unknown fields, so a
rolled-back producer emitting the older shape is always consumable, and old
events in the Pulsar backlog and the MongoDB outbox are always replayable.
Never rewrite history; emit compensating events.

### Dropping the user event store

`user_event_store` is no longer written or read: it copied personal
data that a deletion could not reach. Drop it once the release that stopped
writing it is the only one running, never in the same rollout: a pod of the
older release would recreate the collection on its next write.

```bash
MONGODB_URI='<uri>' pnpm --filter @tropis/backend contract:drop-user-event-store            # report: documents, newest write
MONGODB_URI='<uri>' pnpm --filter @tropis/backend contract:drop-user-event-store --confirm  # drop
```

It refuses (exit 1) while the newest event is less than 24 hours old, and
reports without dropping unless `--confirm` is given. It is a script, not a
migration, because it needs the release before it to be gone. Nothing reads the store, so
no backup is needed for the application; the nightly backups already hold
it for their 14 days.

### Dropping the old credential fields

Password hashes and provider identities moved from `users` to `credentials`.
Migration 0006 copies them and removes nothing, so the release before it still
finds its own. The two releases must not serve sign-ups or password changes at
the same time: each would write where the other does not look. For that one
release, stop the public pods, which belong to the Rollout (the Deployment is at
0 already; Argo CD leaves its replica count alone), and then deploy:

```bash
kubectl -n tropis scale rollouts.argoproj.io/backend-public --replicas=0   # the HPA leaves a 0 alone
kubectl -n tropis scale rollouts.argoproj.io/backend-public --replicas=3   # once Argo CD shows that all its pods are the new release
```

The second one is due before the deploy's smoke test, a few minutes later, which
fails without the API.

Once no older pod is left, and a rollback past that release is no longer
wanted, remove the old copies: until then a dump of `users` still holds hashes.

```bash
MONGODB_URI='<uri>' pnpm --filter @tropis/backend contract:drop-user-credential-fields            # report
MONGODB_URI='<uri>' pnpm --filter @tropis/backend contract:drop-user-credential-fields --confirm  # remove
```

## Data retention

How long each store keeps data, and what deletes it. A change to a period is
a change here and in the setting named, nothing else.

| Store                                  | Data                                                | Kept                                                                                                                                                                                                                   | Enforced by                                                                           |
| -------------------------------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| MongoDB `users`                        | accounts                                            | while live; a deleted account's personal data (email, name, password hash, age, OAuth identity) is removed `DELETED_USER_RETENTION_DAYS` after deletion (30 agreed), the document kept with its id for the audit trail | the daily `UserRetentionJob` (off until the variable is set)                          |
| MongoDB `eventlogs`                    | analytics events                                    | no limit; a user's go when the user is erased                                                                                                                                                                          | [Personal data](#personal-data)                                                       |
| MongoDB `points_events`                | the points ledger                                   | no limit; an erased user's notes become unreadable, the amounts stay                                                                                                                                                   | [Personal data](#personal-data)                                                       |
| Object storage                         | uploaded avatars                                    | until the user is erased                                                                                                                                                                                               | [Personal data](#personal-data)                                                       |
| MongoDB `outbox`                       | events to publish                                   | open rows until dispatched; dispatched and skipped rows 7 days                                                                                                                                                         | TTL index on `expireAt`, `OUTBOX_RETENTION_DAYS`                                      |
| MongoDB `notification_ledger`          | which notification was sent under which key         | 90 days                                                                                                                                                                                                                | TTL index on `expireAt`, `NOTIFICATION_LEDGER_RETENTION_DAYS`                         |
| ClickHouse `analytics`, `audit`        | events, audit trail                                 | 2 years                                                                                                                                                                                                                | table `TTL` (the `0000-*` migrations, `0003-retention`)                               |
| ClickHouse `tracking`                  | product behaviour                                   | 13 months                                                                                                                                                                                                              | table `TTL` (`0004-tracking-retention`)                                               |
| Kafka `cdc.tropis.outbox`              | outbox rows, without names and emails               | up to 8 days: 7, and Kafka deletes a day at a time                                                                                                                                                                     | topic retention (`cdc-topics`)                                                        |
| Lake, behaviour events                 | bronze and silver                                   | 13 months, and 7 days of earlier versions of a table                                                                                                                                                                   | `lake_maintain`, nightly (`data/spark/lake.py`)                                       |
| Lake, domain events                    | bronze and silver                                   | 2 years, and 7 days of earlier versions                                                                                                                                                                                | `lake_maintain`                                                                       |
| Lake, gold, and its copy in ClickHouse | counts, about nobody                                | as far back as silver: behaviour 13 months, domain events 2 years; the signup funnel 12 months, because it has to see who was there before                                                                             | built anew each hour (`data/dbt/macros/kept_since.sql`)                               |
| Pulsar                                 | domain events                                       | acknowledged 3 days; unacknowledged up to the 20 GB backlog quota; `-DLQ` topics until an operator drains them                                                                                                         | namespace retention and backlog quota ([Before a rollout](#before-a-rollout), step 3) |
| Redis state                            | revocations, sessions, locks, dedup, counters, jobs | each key's TTL (a revocation lives as long as its token); finished jobs by count                                                                                                                                       | key TTLs; BullMQ `removeOnComplete` / `removeOnFail`                                  |
| BullMQ `dead-letter`                   | jobs that exhausted their retries                   | 14 days                                                                                                                                                                                                                | `DEAD_LETTER_RETENTION` (`infrastructure/jobs/jobs.registry.ts`)                      |
| Redis cache                            | read cache                                          | each key's TTL (30 s to 5 min), or evicted first                                                                                                                                                                       | key TTLs, `allkeys-lru`                                                               |
| Elasticsearch, pgvector                | user search index, similarity vectors               | as long as the user: a deletion removes them                                                                                                                                                                           | the user projection (`UserProjectionService`)                                         |
| Backups                                | dumps of the stores above                           | 14 days                                                                                                                                                                                                                | the backup job ([Backups](#backups-and-disaster-recovery))                            |
| Logs, traces, metrics                  | telemetry                                           | see [Observability](#observability-in-kubernetes)                                                                                                                                                                      | the LGTM stack's retention settings                                                   |

Both deletions are irreversible, so neither starts by itself:

- **Deleted accounts**: set `DELETED_USER_RETENTION_DAYS=30` in the
  environment's ConfigMap to turn the daily anonymization on (the scheduler
  enqueues it at 04:00 UTC; a worker runs it tenant by tenant and logs
  `user.deleted-users-anonymized` per tenant). Unset, it does nothing.
- **Tracking history**: apply `0004-tracking-retention` by hand
  ([Before a rollout](#before-a-rollout)); from then on parts older than 13 months are dropped as they merge.

Both periods were chosen as conservative defaults (2026-12-22) and still
need a legal confirmation before they are switched on in production.

### Personal data

What each store holds about a person, and how it goes. Deleting a user
(`DeleteUser`) only hides them: the data stays, though no call brings the user
back. **Erasing** removes the data. It runs `DELETED_USER_RETENTION_DAYS` after the deletion, or at once when an admin
calls `UserAdminService.PurgeUser` on a deleted user (the answer to a person
who asks). MongoDB is cleaned in one transaction with the event
`identity.user.erased`; every other store has a consumer of that event. It is
tried again for as long as its store is down or still deleting; any other
failure is tried ten times and then waits in the subscription's dead letters
until an operator sends it again.

| Store                                   | About a person                            | On deletion        | On erasure                                                                                           | By                           |
| --------------------------------------- | ----------------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------- | ---------------------------- |
| MongoDB `users`                         | name, email and age, encrypted; roles     | hidden             | name, email, age and their key removed; id, roles, dates and who added them kept                     | `UserErasureService`         |
| MongoDB `credentials`                   | password hash, provider identity          | disabled           | deleted                                                                                              | `UserErasureService`         |
| Object storage `avatars/<userId>/`      | pictures                                  | kept               | deleted                                                                                              | `user-avatars-sub`           |
| ClickHouse `user_behavior_v2`           | pages, clicks, user agent, browser id     | kept               | deleted, with the signed-out events of the same browsers; rows the lake put back, by `lake_maintain` | `tracking-user-erasure-sub`  |
| ClickHouse `analytics_events_v2`        | recorded events and their payload         | kept               | deleted; rows the lake put back, by `lake_maintain`                                                  | `analytics-user-erasure-sub` |
| MongoDB `eventlogs`                     | the same events                           | kept               | deleted                                                                                              | `analytics-user-erasure-sub` |
| MongoDB `points_events`                 | points given and used, with a note        | kept               | the key of the notes deleted, so they cannot be read; id and amounts kept, so totals still add up    | `points-user-erasure-sub`    |
| Elasticsearch, pgvector, Redis cache    | name, email, profile vector               | deleted            | deleted again (a restored store)                                                                     | `UserProjectionService`      |
| Neo4j                                   | user id, who invited whom                 | membership deleted | ids kept, so invitation chains stay whole                                                            | `membership-graph-sub`       |
| Lake, `tracking_events`                 | what they did, under a pseudonym          | kept               | deleted, with the signed-out events of the same browsers, and every older snapshot with them         | `lake_maintain`              |
| Lake, `domain_events`, `users`          | roles, status, actions, under a pseudonym | kept               | deleted but for the event that says so; "invited by them" becomes `erased`                           | `lake_maintain`              |
| ClickHouse `audit_log_v2`               | who did what, by id                       | kept               | kept for its 2 years: the record that access, and this erasure, happened                             | table `TTL`                  |
| Outbox, Pulsar, Kafka, BullMQ, Temporal | ids; the events of 3 days                 | kept               | gone by their retention above                                                                        | retention                    |
| Backups                                 | all of the above                          | kept               | gone after 14 days                                                                                   | the backup job               |
| Logs, traces                            | ids; emails as a keyed hash               | kept               | gone by their retention                                                                              | the LGTM stack               |

So a person's data is gone from the application's stores within minutes of an
erasure (longer only while a store is down), from the lake and what it put back
into ClickHouse after the next night's `lake_maintain` (03:00 UTC), from the
queues when their retention is over (Kafka the last, up to 8 days), and from the
backups 14 days later.
An erasure that waits shows as lag on its subscription, one that failed as a
message in its `-DLQ`. ClickHouse deletes by rewriting the parts that hold the
rows, by itself once asked: `system.mutations` shows how far it is. A feature that
starts to store something about a person adds a row here and a consumer
(`@OnUserErased`, `infrastructure/messaging/user-erasure.ts`).

**After restoring any store from a backup**, erase again whoever was erased
since that backup: the restored copy still holds them. List them from MongoDB
(`db.users.find({ anonymizedAt: { $gt: ISODate('<backup time>') } }, { tenantId: 1 })`)
or, when MongoDB itself was restored, from the audit log (action `user.purge`;
the ones the retention job erased, it erases again), then call `PurgeUser` for
each. Redriving a tracking or analytics dead-letter message older than an
erasure needs the same.

## Backups and disaster recovery

Targets: one region; **RPO 5 minutes** (at most five minutes of
writes lost) and **RTO 4 hours** (service back within four hours) for the
system of record. Two lines of defence, because they fail differently:

1. **Point-in-time recovery (PITR)** in each store, for the 5-minute RPO:
   continuous capture of every write, restorable to any second in the window.
   It is the store's own feature, run by its operator or managed service, so
   it is set up with the store, not in this repository.
2. **A nightly logical backup off-site** (`infra/k8s/components/backup`), for
   what PITR does not survive: a deleted or corrupted cluster, a destructive
   command that replicates everywhere, the loss of the provider account.

| Store                              | Holds                                        | PITR (RPO 5 min)                                                                                   | Nightly off-site                                                 | RPO / RTO                                                                        |
| ---------------------------------- | -------------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| MongoDB                            | users, tenants, outbox: the system of record | Atlas continuous backup, or Percona Backup for MongoDB with oplog slicing (`pitr.oplogSpanMin: 5`) | `mongodump`                                                      | 5 min / 4 h                                                                      |
| PostgreSQL (when enabled)          | pgvector embeddings, migration state         | WAL archiving to the off-site bucket (WAL-G or pgBackRest, `archive_timeout = 60s`)                | `pg_dump -Fc`                                                    | 5 min / 4 h                                                                      |
| ClickHouse (`logs`)                | analytics, tracking, audit history           | none: `BACKUP ... TO S3` nightly                                                                   | server-side                                                      | 24 h / 4 h; the gap is replayable from Pulsar while its retention (3 days) holds |
| Object storage (when enabled)      | the pictures people uploaded                 | versioning on the bucket                                                                           | a copy of every picture, with checksums                          | 5 min / 4 h                                                                      |
| Redis state                        | revocations, sessions, locks, queues         | AOF `everysec` + replica ([Redis](#redis))                                                         | none                                                             | 1 s / failover                                                                   |
| Vault                              | every secret                                 | none                                                                                               | `vault operator raft snapshot save`, nightly, to the same bucket | 24 h / 1 h                                                                       |
| Elasticsearch, Redis cache, Pulsar | derived or transient                         | none: rebuilt from MongoDB, repopulated, or the outbox replays                                     | none                                                             | n/a                                                                              |
| Neo4j (when enabled)               | who invited whom, copied from MongoDB        | none: [rebuilt from MongoDB](#neo4j)                                                               | none                                                             | n/a                                                                              |

ClickHouse misses the 5-minute target: its history is derived from events
that Pulsar keeps three days after acknowledgement, so a restore replays the
gap rather than losing it. Tighten it (hourly incremental `BACKUP ... TO S3`
with `base_backup`) if analytics must recover faster. Vault is installed
separately; its snapshot needs a token with the `sys/storage/raft/snapshot`
capability, so it runs where Vault runs.

### Nightly off-site backup

`components/backup` (in the staging and prod overlays) runs CronJob
`db-backup` at 03:00 UTC. In one pod: `mongodump` of `MONGODB_URI`, `pg_dump`
when `POSTGRES_HOST` is set (skipped otherwise), ClickHouse's own
`BACKUP DATABASE logs TO S3(tropis_backups, 'clickhouse/<stamp>')` with
`OLAP_ADAPTER=clickhouse`, and with `OBJECTS_ADAPTER=s3` a copy of the
uploaded pictures (`t.<tenant>/avatars/`; a metrics export is gone a day later
and is left out); then the
dumps are copied to `s3://<BACKUP_S3_BUCKET>/dumps/<stamp>/`. It reads the
addresses from the backend's ConfigMap, so it always backs up
the stores the backend uses, and the accounts from `backup-stores-secret`. Nothing is kept in the cluster: a copy next to
the data it protects is lost with it.

Before the first run:

- Write the `BACKUP_S3_*` keys to Vault (`BACKUP_S3_BUCKET`,
  `BACKUP_S3_ENDPOINT` empty for AWS, `BACKUP_S3_ACCESS_KEY_ID`,
  `BACKUP_S3_SECRET_ACCESS_KEY`, `BACKUP_S3_REGION`); ESO syncs them into the
  `backup-s3` Secret.
- With PostgreSQL, write `BACKUP_POSTGRES_USER` and `BACKUP_POSTGRES_PASSWORD`: a
  user that may read everything and change nothing
  ([its SQL](#before-a-rollout)). Not the backend's: row-level security holds
  that one to a tenant's rows, and `pg_dump` refuses to dump part of a table.
- With object storage, write `BACKUP_OBJECTS_ACCESS_KEY` and
  `BACKUP_OBJECTS_SECRET_KEY`: a key that may list and read the uploads bucket
  and not write to it. Until then keep both in Vault, empty. The network policy
  opens port 443 alone, so an S3 on another port needs its own line there. Dumps
  and pictures share the pod's 20 GiB; with more pictures than that, let the
  bucket replicate itself to the other account instead.
- Turn on versioning for the uploads bucket, and expire old versions after 14
  days, like the backups: a picture deleted by mistake can be brought back, and
  an erased person's is gone when their dumps are.
- Give ClickHouse a named collection `tropis_backups` with the bucket URL and
  credentials (server config, `named_collections`), so no credential is part
  of the `BACKUP` query or `system.query_log`, and an account that may back up and
  read no table (`BACKUP_CLICKHOUSE_USER`, `BACKUP_CLICKHOUSE_PASSWORD`). The
  administrator who grants it needs `named_collection_control`:

  ```sql
  CREATE USER tropis_backup IDENTIFIED BY '…';
  GRANT BACKUP ON logs.* TO tropis_backup;
  GRANT S3 ON *.* TO tropis_backup;
  GRANT NAMED COLLECTION ON tropis_backups TO tropis_backup;
  ```

- Make a second key for the bucket that may list and read, for the drill
  (`DRILL_S3_ACCESS_KEY_ID`, `DRILL_S3_SECRET_ACCESS_KEY`).

#### Off-site bucket

In another account (or at least another region) than the cluster, so one
compromised account cannot delete both:

- versioning on, and **object lock** in compliance mode for 14 days: nobody,
  including an attacker with the backup credentials, can delete or overwrite
  a backup inside that window;
- default encryption (SSE-KMS) on;
- a lifecycle rule that expires objects after 14 days ([Data retention](#data-retention));
- credentials for the backup job that can `PutObject` only (no delete, no list
  of other buckets).

#### Alerts

`BackupMissing` (critical): no successful run for 26 hours, counted from its
creation for a CronJob that never succeeded. `BackupFailed` (warning): a run
failed and none has succeeded since. `RestoreDrillNotPassed` (warning): the
[drill](#restore-drill) has not passed for 8 days, whatever the reason. The first
two, for each environment, read kube-state-metrics (`infra/prometheus/alerts-k8s.yml`).

**Local (Compose):**

```bash
make backup                        # ./backups/<UTC timestamp>/
make restore TS=20260812-030000    # destructive; asks you to type 'yes'
# optional offsite copy: takes a fresh backup and mirrors it (needs mc on the host)
mc alias set backup https://s3.example.com ACCESS_KEY SECRET_KEY
MC_ALIAS=backup MC_BUCKET=backups ./infra/backup/backup.sh
```

The scripts in `infra/backup/` run with `set -euo pipefail` and refuse to run
unless the three containers are up. `BACKUP_DIR` and the `*_CONTAINER`,
`PG_USER`, `PG_DB`, `CH_DB` variables override the defaults. Restore uses
`mongorestore --drop`, `pg_restore --clean`, and drops each ClickHouse table and
view before it creates it again. Run `make migrate` after it: the ClickHouse row
policies and the backend's role are in no backup.

### Restore drill

A backup that has never been restored is a hope.

**Every week, by itself.** CronJob `restore-drill` (Sunday 08:00 UTC,
`infra/k8s/components/backup/restore-drill.sh`) takes the newest backup,
restores it into throwaway MongoDB, PostgreSQL and ClickHouse beside it in the
pod, counts what came back and compares each picture with its checksum. It fails
when a dump is damaged, a store comes back empty or the newest backup is older
than 48 hours, and tells the Pushgateway how old the backup was, how long each
store took and how many rows it had (`tropis_restore_drill_*`). To run it now:
`kubectl -n tropis create job --from=cronjob/restore-drill drill-now`.

**Every quarter, by people**, for what the job cannot try: point-in-time
recovery, and a backend on the restored data. Timed, and the result written in
the on-call log (the time taken is the real RTO):

1. Into a scratch environment (a dev cluster, never production), restore:
   - MongoDB from PITR to a chosen second (Atlas: _Restore → Point in time_;
     PBM: `pbm restore --time=<ts>`), and separately from last night's
     `mongodb.archive.gz` (`mongorestore --archive --gzip --drop`);
   - PostgreSQL from WAL to a chosen time, and from `postgres.dump`
     (`pg_restore --clean --if-exists`). A dump names roles and does not hold
     them, so create [the accounts](#before-a-rollout) first;
   - ClickHouse: `RESTORE DATABASE logs FROM S3(tropis_backups, 'clickhouse/<stamp>')`.
     The backup has no row policies, which are the tenant fence, and not the
     backend's role, but does have the record that they were made. Remove that and
     run the migrations, before anything queries it:
     `DELETE FROM logs.schema_migrations WHERE id IN ('0006-tenant-row-policies', '0007-backend-role', '0008-audit-event-id', '0009-backend-mutations')`,
     then the backend-migrate image. `SELECT count() FROM system.row_policies`
     answers 5.
2. Point a backend at it and check: `/readyz` green, an admin signs in, the
   user count matches the source at the chosen time, a tracking query
   returns data.
3. Record the time from "start" to "check passed" and what got in the way;
   fix the runbook before the next drill.

## Deploy checklist

- [ ] Placeholders replaced ([list](#placeholders-to-replace-before-the-first-deploy)), including the `rpc.` and `admin-rpc.` hosts
- [ ] GHCR pull secret attached to the namespace's `default` ServiceAccount if the packages are private ([Tags and registry](#tags-and-registry))
- [ ] Last, once everything below is done: repository variable `DEPLOY_ENABLED` = `true` ([Going live](#going-live))
- [ ] GitHub environment `production` with required reviewers, deployment branch `master`, `ARGOCD_SERVER` and `ARGOCD_AUTH_TOKEN` ([Placeholders](#placeholders-to-replace-before-the-first-deploy)); the `staging` one with its own ([Staging](#staging)); the runner, and a ruleset that lets only the workflows push `deploy/*`
- [ ] Every tenant registered and active in the tenant directory, including the console's (`VITE_TENANT_ID`) and `OAUTH_TENANT_ID` ([Before a rollout](#before-a-rollout))
- [ ] An operator account promoted, and an admin in each tenant that needs one ([Before a rollout](#before-a-rollout))
- [ ] `admin-rpc.` open only to the office or VPN: `clientCIDRs` of the `admin-rpc` SecurityPolicy set, and a call from outside them refused ([Gateway](#gateway))
- [ ] The `MIGRATE_*` accounts are in Vault ([Before a rollout](#before-a-rollout))
- [ ] The ClickHouse accounts exist, and the backend's cannot delete from `logs.audit_log_v2`
- [ ] The environment's Pulsar namespace and rights created (`infra/pulsar/setup.sh`), and the broker asks for tokens
- [ ] The environment's Temporal namespace created
- [ ] `SERVICE_CALLER_TOKENS` set, each caller with its tenants and methods: in production backend-internal does not start on the shared `SERVICE_TOKEN` alone
- [ ] `API_KEY_SEAL_KEY` and `USER_DATA_KEY` in Vault (`make auth-keys` prints them), and a copy of `USER_DATA_KEY` kept elsewhere ([Rotation](#rotation)); partner keys issued per tenant ([API keys](api-conventions.md#api-keys))
- [ ] Release tags start CI, and so `deploy-prod.yml`: `RELEASE_PLEASE_TOKEN` set to a PAT or App token, or tags pushed by hand ([Pipeline](#pipeline))
- [ ] Datastores provisioned (managed or self-hosted) and every endpoint set in the ConfigMap
- [ ] Kubernetes ≥ 1.30 when the overlay includes `components/keys` (its `preStop` uses the kubelet `sleep` action)
- [ ] Nodes keep time with NTP (chrony or the provider's time sync): signed requests are accepted within ±300 s of the server clock and tokens expire by it; `ClockSkewHigh` and `ClockNotSynchronised` watch it
- [ ] Secrets in Vault at `secret/tropis` (staging `secret/tropis-staging`), synced by ESO serving `external-secrets.io/v1` with the Kubernetes-auth role bound to `vault-eso`; Stakater Reloader installed; every needed key mapped in the `ExternalSecret`; no value from `overlays/dev` or `.env.example` reused (the backend refuses them in production)
- [ ] Prometheus in the `monitoring` namespace scraping with `infra/prometheus/prometheus-k8s.yml` (or its `nestjs` job), loading `slo.yml`, `alerts.yml` and `alerts-k8s.yml` (and `alerts-data.yml` with the data platform); kube-state-metrics installed ([Production configuration](#production-configuration))
- [ ] Envoy Gateway and the `envoy` GatewayClass installed, cert-manager with Gateway API support, and DNS pointed at the Envoy Service's address ([Gateway](#gateway))
- [ ] cert-manager and the `letsencrypt-prod` ClusterIssuer in place
- [ ] metrics-server (HPAs), KEDA (the workers' `ScaledObject`s), Argo Rollouts ([Canary](#canary)) and Kyverno ([Signed images](#signed-images)) installed
- [ ] If the CNI enforces NetworkPolicy: the ports in `allow-backend-egress` match the datastores in use, and its `to:` tightened to their CIDRs
- [ ] Every dependency each role requires on `/readyz` is reachable, and every adapter the deployment does not run set to `disabled` ([Production configuration](#production-configuration))
- [ ] Argo CD installed, `infra/argocd/project.yaml` and the Applications applied with the real repo URL ([GitOps](#gitops-with-argo-cd))
- [ ] Backups scheduled and a [restore drill](#restore-drill) passed
- [ ] [security-checklist.md](security-checklist.md) worked through

## Native distribution

The helm web app (`apps/frontend/helm/`) ships to four channels. The PWA is the
default. The native shells (Capacitor for Android and iOS, Tauri for desktop)
wrap the **built** web app from `apps/frontend/helm/dist/` and contain no
business logic; shell layout rules are in
[project-structure.md](project-structure.md#desktop-and-mobile-shells),
and the channel choice in
[tech-decisions.md](tech-decisions.md#frontend-capability-map).

| Channel   | Shell                                                                                   | What ships                     | Updates        |
| --------- | --------------------------------------------------------------------------------------- | ------------------------------ | -------------- |
| Web / PWA | none (`vite-plugin-pwa`, `registerType: 'autoUpdate'`)                                  | `dist/` on any static host     | instant        |
| Android   | Capacitor 7 (`apps/frontend/helm/android/`, committed Gradle project)                   | APK/AAB embedding `dist/`      | store review   |
| iOS       | Capacitor 7 (`apps/frontend/helm/ios/`, committed Xcode project; `Pods/` is gitignored) | IPA embedding `dist/`          | store review   |
| Desktop   | Tauri v2 (`apps/desktop/`, standalone crate in `src-tauri/`)                            | .app/.dmg/.exe/.deb installers | itself, signed |

### Build-time endpoints

The shells load the built web app, so the API endpoints are baked in at
`pnpm build` time from `apps/frontend/helm/.env` (read by `src/lib/env.ts`):
`VITE_API_BASE_URL`, `VITE_WS_URL`, `VITE_RPC_URL`, `VITE_ADMIN_RPC_URL`,
`VITE_SITE_URL` and `VITE_TENANT_ID`.

Inside a phone or emulator, `localhost` is the device. For device builds point
them at a backend the device can reach, such as your machine's LAN IP:

```
VITE_API_BASE_URL=http://192.168.1.20:3100
VITE_WS_URL=http://192.168.1.20:3100
VITE_RPC_URL=http://192.168.1.20:50051
VITE_ADMIN_RPC_URL=http://192.168.1.20:50071
```

Then rebuild (`pnpm --filter @tropis/helm build:release`) and re-sync or
re-bundle. On the Android emulator, `10.0.2.2` is the host.

A shell build is a release build: `build:release` (used by `make android` and
the iOS steps below) and a Tauri release (`make desktop`; Tauri sets
`TAURI_ENV_DEBUG=false`) fail unless all six `VITE_*` values are set, in the
environment or in `apps/frontend/helm/.env`, and name the missing ones. The
local-dev fallback of `src/lib/env.ts` only serves `vite dev` and the builds
that run tests; a shipped app built on it would call localhost and sign in to
`dev`. The web images enforce the same in their Dockerfiles.

The desktop shell opens a sign-in page only on the origin of
`VITE_API_BASE_URL`, read the same way when the shell is compiled (the
environment, then helm's `.env` files; `src-tauri/build.rs`), and only
over https in a release build: a release pointed at a plain-http API cannot
sign in with Google or GitHub.

A mobile build may also set `VITE_STORE_URL`, the page of the app in that
platform's store: the screen that asks for an update opens it. Without it the
screen names the store in words.

### App versions

All apps have the version of the root `package.json`, which the release PR
raises. The console reads it at build time (`VITE_APP_VERSION`), and so do
Android (`android/app/build.gradle`; the version code is computed from it) and
the desktop shell (`tauri.conf.json`). Xcode reads no JSON, so iOS gets it when
archiving ([iOS](#ios-capacitor)). Which versions the server still accepts:
[Old clients](api-conventions.md#old-clients).

### Native prerequisites

| Platform | Needs                                                                                                                                                       |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PWA      | Node 22+, pnpm                                                                                                                                              |
| Android  | Android Studio + Android SDK 35 (`compileSdk`/`targetSdk` 35, `minSdk` 23), JDK 21                                                                          |
| iOS      | macOS, full Xcode (not only the Command Line Tools), CocoaPods (`brew install cocoapods`)                                                                   |
| Desktop  | Rust toolchain (rustup). Linux also: `libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev` |

### PWA

```bash
pnpm --filter @tropis/helm build     # dist/ including the manifest and service worker
```

Deploy `dist/` like the web build (the helm image serves it). The service
worker never sees `/api/`: it has no rule for those requests, and the
navigation fallback excludes them (`vite.config.ts`), so auth and data
responses always come from the backend. PWA requirements are in
[web-quality.md](web-quality.md#pwa).

### Android (Capacitor)

```bash
make android                                     # helm build + cap sync android
pnpm --filter @tropis/helm cap:android           # opens Android Studio: Run, or Build > Generate Signed Bundle
cd apps/frontend/helm/android && ./gradlew assembleDebug   # headless debug APK (needs the SDK)
```

`cap sync` copies `dist/` into `android/app/src/main/assets/public` and links
the native plugins (secure storage, browser, app) into the Gradle project. The config
sets `androidScheme: 'https'`, so the app's origin is `https://localhost`: the
OAuth PKCE challenge (WebCrypto) and the service worker exist only in a secure
context. An https page may not call plain-http endpoints and Android blocks
cleartext traffic, so the http LAN endpoints of
[Build-time endpoints](#build-time-endpoints) need `CAP_DEV_HTTP=1` at
`cap sync` time, which allows mixed content and cleartext. Use it for device
development only and never ship a build synced with it; https endpoints (a TLS
tunnel or a trusted local certificate) need no flag.

### iOS (Capacitor)

The Xcode project, workspace and Podfile are committed; `Pods/` is not, so each
clone runs `pod install`, which needs full Xcode.

```bash
sudo xcode-select --switch /Applications/Xcode.app
sudo xcodebuild -license accept
pnpm install                                     # the Podfile references Capacitor inside node_modules
pnpm --filter @tropis/helm build:release         # fails unless the VITE_* endpoints are set
cd apps/frontend/helm/ios/App && pod install
cd ../.. && npx cap sync ios
npx cap open ios                                 # Xcode: set the signing team, then Run
# For the store: the release's version, and a build number that grows.
cd ios/App && xcodebuild archive -workspace App.xcworkspace -scheme App \
  -archivePath build/App.xcarchive -allowProvisioningUpdates \
  MARKETING_VERSION="$(node -p "require('../../../../../package.json').version")" \
  CURRENT_PROJECT_VERSION="$(git rev-list --count HEAD)"
```

### Desktop (Tauri)

```bash
make desktop                                     # installers (runs the helm build first)
cd apps/desktop && pnpm run bundle               # same as make desktop
cd apps/desktop && pnpm run build                # binary only (--no-bundle), no installer tooling
cd apps/desktop && pnpm tauri dev                # window against the Vite dev server
```

`tauri.conf.json` sets `beforeBuildCommand` (helm build), `frontendDist`
(`apps/frontend/helm/dist`), `devUrl` (`http://localhost:5173`) and
`beforeDevCommand` (helm dev server). Installers land in
`apps/desktop/src-tauri/target/release/bundle/` (macOS: `macos/Tropis.app`,
`dmg/Tropis_*.dmg`). Local builds are unsigned; distribution needs code signing
(and notarization on macOS). CI compiles the shell on Linux with
`tauri build --no-bundle` (`ci-rust.yml` `desktop` job).

### Desktop updates

An installed desktop app looks for a newer version when it starts and every six
hours, and offers it; it installs only when the user agrees, since that restarts
the app. The screen for a version the server refuses installs it too.

`desktop-release.yml` builds the installers of a release for macOS (Apple and
Intel), Linux and Windows after `deploy-prod.yml` deployed it, uploads them to
the GitHub release, and then writes `latest.json` to the fixed release
`desktop-latest`, which the apps read. A failed platform stops all of it, so
nobody is left behind, and a run for an older release than the announced one
fails. A rollback of the servers does not touch the apps. On Linux an app
updates from the kind of file it was installed from, the AppImage or the .deb
(which asks for the administrator's password).

An update is installed only when it is signed with the key whose public half the
app was built with, so control of the download is not enough to put code on a
desktop. Builds without that key, every local one included, have no updater.

It is off until this is done once:

1. `cd apps/desktop && pnpm tauri signer generate -w ~/tropis-updater.key`, with
   a password. Keep the key and the password in a password manager as well: an
   app accepts no other key, so losing it means every user installs by hand.
2. In GitHub, an environment `desktop-release` with required reviewers, holding
   the secrets `TAURI_SIGNING_PRIVATE_KEY` and
   `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
3. Repository variables: `TROPIS_UPDATER_PUBKEY` (the content of the `.pub`
   file), the `VITE_*` endpoints, and `DESKTOP_RELEASE_ENABLED=true`.

This signature is about updates only. macOS and Windows also warn about apps
without a developer certificate of theirs ([Store submission](#store-submission)).

### Native origins and CORS

The shells serve their bundle from a custom scheme, not a network origin, so
`CORS_ORIGIN` does not cover them. These origins are constants, always allowed
by the backend (`NATIVE_APP_ORIGINS` in
`apps/backend/src/config/cors.constants.ts`, used for REST, realtime and the
public RPC listener):

| Client                           | Origin                   |
| -------------------------------- | ------------------------ |
| Desktop (macOS, Linux)           | `tauri://localhost`      |
| Desktop (Windows)                | `http://tauri.localhost` |
| iOS                              | `capacitor://localhost`  |
| Android (default scheme)         | `http://localhost`       |
| Android (`androidScheme: https`) | `https://localhost`      |

Any other gateway in front of the API needs the same five entries. Four of
them (all but `http://localhost`) are also the native session origins that may
receive a refresh token in a body ([Native sessions](#native-sessions)). Without
them each app builds, launches and shows the login screen, then fails at
sign-in with a CORS error.

### Native sessions

The shells' origins are cross-site to the API, so the browser never stores or
sends the `SameSite=Strict` refresh cookie (`tropis_rt`) for them. They keep
the refresh token in OS secure storage instead and use the native session
flow (contract and rules:
[api-conventions.md](api-conventions.md#native-sessions)):

| Shell   | Refresh token                                                                                                                                                                                                                                                                                                                                                                                                              | OAuth start                                                         | OAuth return                                                                                                                          |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| iOS     | Keychain, `afterFirstUnlockThisDeviceOnly`, never synced (`@aparajita/capacitor-secure-storage` 7.1.6)                                                                                                                                                                                                                                                                                                                     | `@capacitor/browser` 7.0.5 (SFSafariViewController)                 | `tropis` URL type in `ios/App/App/Info.plist` (`CFBundleURLTypes`) → `@capacitor/app` `appUrlOpen`                                    |
| Android | Android Keystore-encrypted storage (same plugin)                                                                                                                                                                                                                                                                                                                                                                           | `@capacitor/browser` (Custom Tabs)                                  | intent filter `tropis://auth/callback` in `android/app/src/main/AndroidManifest.xml` → `appUrlOpen`                                   |
| Desktop | OS keyring through the shell's `session_token_get` / `set` / `clear` commands (`keyring` 4.2: macOS Keychain, Windows Credential Manager, Secret Service; on Linux a Secret Service provider such as GNOME Keyring or KWallet must be running, otherwise the session cannot be stored and native sign-in fails; a failed write after a refresh ends the session at once, because the server has already rotated the token) | `open_oauth_url` (opens only `http(s)://…/api/auth/google\|github`) | `tauri-plugin-deep-link` 2.6 (scheme `tropis` in `tauri.conf.json`), `tauri-plugin-single-instance` forwards it to the running window |

- **Detection**: helm uses the native flow when it runs in a shell
  (`Capacitor.isNativePlatform()` or the Tauri runtime) **and** the page origin
  is a native session origin (`src/lib/native.ts`). `pnpm tauri dev` and
  Capacitor live reload load the Vite dev server, a web origin, so they keep the
  cookie flow.
- **OAuth**: the console opens the provider in the system browser with
  `&redirect=tropis://auth/callback`; the backend returns the one-time code to
  that deep link, the shell routes it to the in-app `/auth/callback`, and the
  code is exchanged with the PKCE verifier like the web flow. The return URL
  must be listed in the backend's `NATIVE_OAUTH_REDIRECTS` (default
  `tropis://auth/callback`). A rebranded app with its own scheme changes the
  scheme in `AndroidManifest.xml`, `Info.plist`, `tauri.conf.json`
  (`plugins.deep-link`), `src-tauri/src/oauth.rs`, `src/lib/native.ts` and
  `NATIVE_OAUTH_REDIRECTS`.
- **Why the OS store**: a refresh token in Web Storage would be readable by any
  script in the webview; the Keychain, Keystore and keyring keep it outside the
  page and tied to the installed app.
- **Desktop permissions**: `capabilities/default.json` grants `core:default`
  and the shell's own commands only (an app manifest in `build.rs` makes them
  deny-by-default). The deep-link plugin is used from Rust and exposes nothing
  to the page. The opener plugin takes over links to a new window, so
  `scripts/build-config.mjs` lets the page open the addresses of this build's
  `VITE_TOOL_URLS` with it (the "Open" links of the System page), and no other.

To try a device build: point the `VITE_*` endpoints at a reachable backend
([Build-time endpoints](#build-time-endpoints)), build helm, sync or bundle the
shell, sign in with a password, quit and relaunch (the session restores), then
sign in with Google or GitHub (the system browser opens and returns to the
app). An OAuth provider must allow the backend's callback URL, and
`OAUTH_TENANT_ID` must be set ([development.md](development.md#oauth)).

### Desktop content security policy

`apps/desktop/src-tauri/tauri.conf.json` sets `app.security.csp`:
`default-src 'self'`, `script-src 'self'` (Tauri adds the hash of the inline
theme script at build time), `style-src 'self' 'unsafe-inline'` (helm injects
inline styles), `object-src 'none'`, `frame-ancestors 'none'` and a
`connect-src` of `'self'`, the IPC origins and the local default endpoints.
`pnpm run build` / `bundle` in `apps/desktop` first run
`scripts/build-config.mjs`, which writes `src-tauri/gen/build.conf.json` with a
`connect-src` naming the endpoints of this build (the `VITE_*` values from
helm's `.env` files and the environment, as Vite reads them) and, when
`VITE_TURNSTILE_SITE_KEY` is set, `https://challenges.cloudflare.com` in
`script-src` and `frame-src`, and pass it to `tauri build --config`. A build without it (`cargo` alone, CI's
`tauri build --no-bundle`) can reach only the local default endpoints.

### Verification status

CI compiles the desktop shell on every pull request, and the native session
code has unit tests (SDK, helm with mocked plugins, the Rust command wrappers).

`app-packages.yml`, run by hand (Actions, App packages), builds the packages of
all five platforms, installs each on a machine of its kind (an Android emulator,
an iOS simulator, macOS, Linux, Windows) and opens it. On Android it waits for
the sign-in form; elsewhere it checks that the app stays open and keeps a
picture to look at. Run it after a change to a shell or an update of Capacitor
or Tauri. Nothing in it is signed, no backend answers and nobody signs in: test
that on real devices before shipping.

### Store submission

- **Play Store**: signed AAB from Android Studio to the Play Console. https://developer.android.com/distribute
- **App Store**: Xcode Archive to App Store Connect (Apple Developer Program). https://developer.apple.com/app-store/submissions/
- **macOS outside the App Store**: Developer ID signing + `xcrun notarytool`. https://tauri.app/distribute/sign/macos/
- **Windows / Linux**: MSI/NSIS with Authenticode; .deb/.AppImage need no store. https://tauri.app/distribute/

### Branding checklist

- [ ] Redraw the console's icons, its preview picture and the Android and iOS icons and splash screens (`node apps/frontend/helm/scripts/generate-icons.mjs`: colours from `packages/design-tokens`, the drawing in the script); update the name and colors in the PWA manifest (`vite.config.ts`) and `theme-color` in `index.html`
- [ ] Regenerate the Tauri icon set from one 1024 px source: `cd apps/desktop && pnpm tauri icon path/to/icon.png` (writes `src-tauri/icons/`, not the Capacitor projects)
- [ ] Change the placeholder id `dev.tropis.app`: `appId` in `apps/frontend/helm/capacitor.config.ts`, `identifier` in `apps/desktop/src-tauri/tauri.conf.json`, `applicationId` and `namespace` in `apps/frontend/helm/android/app/build.gradle`
- [ ] Set the display name: `appName` (`capacitor.config.ts`), `productName` and the window `title` (`tauri.conf.json`), `app_name` in `android/app/src/main/res/values/strings.xml`

## kubectl cheat sheet

```bash
kubectl config current-context                   # which cluster am I talking to?
kubectl get pods -n <ns>                         # what is running or crashing
kubectl describe pod <pod> -n <ns>               # why: read Events first
kubectl logs <pod> -n <ns>                       # container logs (-f to follow)
kubectl get all -n <ns>                          # everything in a namespace
kubectl rollout status deploy/<d> -n <ns>        # is the update done?
kubectl rollout undo deploy/<d> -n <ns>          # back to the previous ReplicaSet, until Argo CD's next look
kubectl port-forward svc/<svc> -n <ns> 8088:80   # reach it locally
```

`describe` and `logs` explain most failures. Check the context before anything
destructive.
