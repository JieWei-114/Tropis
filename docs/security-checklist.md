# Pre-Launch Security Checklist

Work through every item before exposing an environment to real users. "Done" means verified, not assumed. Items marked **Implemented** describe what the repository already provides; the checkbox is still ticked only after verifying it in the target environment.

## Threat model (STRIDE)

Each trust boundary, the threats across it in STRIDE terms (**S**poofing,
**T**ampering, **R**epudiation, **I**nformation disclosure, **D**enial of
service, **E**levation of privilege), the control that answers each, and the
gaps still open. A new boundary (a partner API, an outbound webhook, a new
store) gets its own table before it ships. Gaps name the review item that
closes them.

### 1. Internet → gateway and public API (browser, site, native shells)

| Threat                                             | Control                                                                                                                                                                                                                                                                                                                                       | Gap                                                                 |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| S: a stolen or forged access token                 | Short-lived JWT verified on every call, with revocation, account status and tenant read per call (`foundation/auth/services/token-verifier.service.ts`); refresh token in an HttpOnly, SameSite=Strict cookie (`foundation/auth/cookies/refresh-cookie.ts`) or the native shells' secure store (`apps/desktop/src-tauri/src/secure_store.rs`) |                                                                     |
| S: password guessing, credential stuffing          | Lockout per email and per email + IP (`foundation/auth/services/login-lockout.service.ts`); rate limits per address before the token is checked, per user after (`transport/rpc/interceptors/ratelimit.interceptor.ts`)                                                                                                                       | No bot protection or WAF at the edge (D-06, with the first partner) |
| S: an OAuth flow hijacked                          | PKCE with a durable verifier store (`packages/sdk/src/auth/pkce.ts`); the desktop shell opens only its build's API origin over HTTPS (`apps/desktop/src-tauri/src/oauth.rs`)                                                                                                                                                                  |                                                                     |
| T: a request altered in transit                    | TLS at the gateway (cert-manager); request signing for machine callers, with nonce replay protection (`transport/http/guards/signature.guard.ts`)                                                                                                                                                                                             |                                                                     |
| R: a user denies an action                         | Audit trail of mutations with the verified actor and tenant (`common/audit/audit-log.service.ts`)                                                                                                                                                                                                                                             | An entry the outbox cannot take (MongoDB down) is only in the logs  |
| I: one tenant reads another's data                 | Tenant from the verified token only; a header that contradicts it is refused (`kernel/tenant/tenant-resolution.ts`); every document query is tenant-scoped (`infrastructure/documents/tenant-scope.ts`)                                                                                                                                       |                                                                     |
| I: secrets or personal data in responses and logs  | Errors carry codes, not internals; logs redact credentials and hash emails with a keyed HMAC (`kernel/observability/redaction.ts`)                                                                                                                                                                                                            |                                                                     |
| D: request floods, slow clients, stream exhaustion | Rate limits; in-flight cap, server deadline and per-address stream caps (`transport/rpc/interceptors/admission.interceptor.ts`); 1 MiB request cap                                                                                                                                                                                            | No edge WAF (D-06, with the first partner)                          |
| E: a user acts beyond their role                   | Every RPC declares `@Authorize` or `@Public`, checked against the policy before the handler (`transport/rpc/interceptors/authorization.interceptor.ts`, `apps/backend/policy/authz.rego`); closed by default; administration is on its own listener and host, open only to listed networks (`infra/k8s/overlays/prod/gateway.yaml`)           |                                                                     |

### 2. Our services → the internal RPC tier

| Threat                                    | Control                                                                                                                                                         | Gap                                                                           |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| S: a pod pretends to be a trusted service | A token per caller, compared in constant time (`transport/rpc/interceptors/service-identity.interceptor.ts`); internal listener on its own port, ClusterIP only | Tokens travel in a header; mTLS / SPIFFE would bind identity to the transport |
| E: a caller reaches another tenant        | Each caller is held to its tenant list; production refuses an unbound caller ([api-conventions.md](api-conventions.md#tiers))                                   |                                                                               |
| I: internal methods exposed publicly      | Internal services are served on the internal listener only (`transport/rpc/rpc-server.service.ts`)                                                              |                                                                               |

### 3. Backend → datastores and brokers

| Threat                                      | Control                                                                                                                                                                                                             | Gap                                                                                         |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| S: anything in the cluster talks to a store | NetworkPolicy: egress per role, ingress to ops ports from `monitoring` only (`infra/k8s/base/networkpolicy.yaml`); MongoDB must authenticate in production (`config/env.validation.ts`)                             | Pulsar has no authentication or authorization yet (A-025); Redis traffic is not TLS (A-026) |
| T: a duplicated or replayed event           | Each event carries a stable id from the outbox; delivery is at least once, and a consumer claims the id before handling, so a redelivery or a replay is handled once (`infrastructure/messaging/event-consumer.ts`) |                                                                                             |
| I: credentials leak from the repository     | Secrets only from Vault through ESO; production refuses the development placeholders committed to the repo (`config/dev-secrets.constants.ts`)                                                                      |                                                                                             |
| D: state evicted or lost                    | The state Redis must not evict, should persist and have a replica (`infrastructure/connections/redis/redis-connection.module.ts`); backups and PITR ([deployment.md](deployment.md#backups-and-disaster-recovery))  |                                                                                             |

### 4. CI → registry → cluster

| Threat                                              | Control                                                                                                                                                | Gap                                                                                                              |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| T: a tampered or substituted image                  | Images scanned, pushed once, attested (provenance and SBOM); the deploy pins digests after verifying the attestation (`.github/scripts/pin-images.sh`) | The cluster does not verify signatures itself (no admission policy); an image applied by hand bypasses the check |
| T: a malicious dependency                           | Lockfiles, `cargo deny` (`deny.toml`), `pnpm audit` and the nightly audit workflow                                                                     |                                                                                                                  |
| E: a workflow gains write access it should not have | Workflow permissions read-only by default; the production kubeconfig only in the `production` environment                                              |                                                                                                                  |

### 5. Operators → cluster and tools

| Threat                                      | Control                                                                                                                                       | Gap                              |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| E: an admin UI reachable from outside       | Bull Board and Swagger off in production; datastore UIs only in Compose                                                                       |                                  |
| R: who changed what in the cluster          | Kubernetes audit log (the provider's)                                                                                                         | Not shipped to the log stack yet |
| T: a destructive command on production data | Destructive steps are scripts with a dry run and `--confirm` (e.g. `apps/backend/scripts/drop-user-event-store.ts`); backups with object lock |                                  |

## Secrets & credentials

- [ ] All default/dev credentials rotated (Mongo, Postgres, Redis, MinIO, Grafana admin, pgAdmin, Vault), including the ones the Compose stack (`infra/docker/docker-compose.yml`) leaves open: the ClickHouse `default` user (empty password), Elasticsearch (`xpack.security.enabled: false`), Temporal Postgres (`temporal`/`temporal`), and MongoDB and Redis, which run without authentication. Compose binds every published port to `127.0.0.1`, so they are reachable from the host only, never from the network
- [ ] No secrets committed — staging and prod get their Secrets from External Secrets Operator + Vault, never from git (see [deployment.md](deployment.md#secrets-in-production)); `.env` files gitignored
  - **Implemented**: the base carries no Secret; the placeholder lives in `infra/k8s/overlays/dev` (and local-kind on top of it), and the staging and prod overlays include `infra/k8s/components/external-secrets` (ESO `external-secrets.io/v1`, Vault over HTTPS with Kubernetes auth, no static token; Reloader restarts the pods when a secret rotates). Prerequisites: ESO, Reloader, the Vault role and the secrets at `secret/tropis` (staging `secret/tropis-staging`).
  - **Implemented**: with `NODE_ENV=production` the backend refuses to start on a secret committed to the repository (`apps/backend/src/config/dev-secrets.constants.ts`, kept complete by `dev-secrets.spec.ts`), unless `ALLOW_DEV_SECRETS=true`, which only the dev and local-kind overlays set.
  - **Implemented**: one Secret per workload with only the keys it uses ([deployment.md](deployment.md#secrets-in-production)); the private keys are in their own, which only the holder of the keys reads.
- [ ] **gitleaks** secret scan green in CI and run once over the full git history
  - **Implemented**: the `ci.yml` `secrets` job runs `gitleaks/gitleaks-action` with `fetch-depth: 0` on every push/PR to `master` and `develop`.
- [ ] `JWT_PRIVATE_KEY` and `AUTH_HMAC_KEY` are random, one set per environment (`make auth-keys`; shape enforced in `apps/backend/src/config/env.validation.ts`, no default)
  - **Implemented**: access tokens are signed with Ed25519, so a process that only verifies them (the admin and internal roles) holds public keys and can forge nothing; `token-issuer-only-where-people-sign-in` (dependency-cruiser) keeps the signer out of every other role.
- [ ] Vault: dev mode OFF in production, auto-unseal configured, root token revoked, least-privilege policies (`infra/vault/policy.hcl`) reviewed

## Transport & network

- [ ] TLS on all public endpoints (cert-manager + the Gateway, `infra/k8s/overlays/prod/gateway.yaml`); HSTS enabled (the backend sends it via `helmet()` defaults)
- [ ] CORS locked to explicit production origins — `CORS_ORIGIN` (comma-separated, parsed by `apps/backend/src/config/cors.constants.ts`); no `*`. The same allow-list guards REST, realtime and the public RPC listener (`transport/rpc/rpc-cors.ts`, which echoes only listed origins and does not allow credentials). The fixed native-shell origins (`NATIVE_APP_ORIGINS`: Tauri and Capacitor) are always appended.
- [ ] Rate limiting enabled on auth and public endpoints and verified with a load test
  - **Implemented (REST)**: `ThrottlerBehindProxyGuard` is a global guard of the public role (`roles/public/public.module.ts`; `trust proxy` set in `roles/shared/http.surface.ts`); the `auth` throttler (`RATE_LIMIT_AUTH` per `RATE_LIMIT_TTL_MS`) applies only to the routes that declare it: login, the OAuth code exchange and the OAuth callbacks (refresh has its own looser `refresh` limit, `RATE_LIMIT_REFRESH`). A rejected request answers `429 RATE_LIMITED` with a `Retry-After` header. The counters live in Redis through the ratelimit port (`transport/http/guards/ratelimit-throttler.storage.ts`), so the limits hold across replicas; they fail open when the store is unavailable. The client address is the right-most `X-Forwarded-For` hop (`trust proxy 1`), so a client cannot pick its own address by sending the header; `X-Real-IP` is ignored. RPC calls never pass through Nest guards (`RpcServer` dispatches them itself), so RPC has its own limiter (below).
  - **Implemented (RPC)**: the public RPC listener's rate-limit interceptor (`transport/rpc/interceptors/ratelimit.interceptor.ts`) applies the same named limits (`transport/http/guards/throttle-limits.ts`): `default` on every method and `auth` on `Login`, counted per client address and per verified user, failing open when the store is down. Every public method declares `@Authorize` or `@Public` or the server does not start; calls get a deadline (client's, capped at 10 s), an in-flight cap with load shedding (`RPC_MAX_IN_FLIGHT`), a 1 MiB message cap and HTTP/1.1 and HTTP/2 transport limits ([api-conventions.md](api-conventions.md#rpc-hardening)).
  - **Implemented (RPC login only)**: `AuthService.Login` (`foundation/auth/controllers/auth.rpc.controller.ts`) runs the lockout below and adds its own limit of 10 attempts per email per tenant per 60 s, counted on every attempt through the ratelimit port (one atomic Redis script). It fails open when the rate-limit store is unavailable.
  - **Implemented (sign-up)**: self sign-up (`UserService/SignUp`, first OAuth sign-in) is counted per client address across tenants (`SIGNUP_RATE_LIMIT_IP`, default 10) and per tenant (`SIGNUP_RATE_LIMIT_TENANT`, default 200) per `SIGNUP_RATE_LIMIT_WINDOW_S` (3600 s), then `RATE_LIMITED`; it fails open when the store is unavailable (`foundation/user/services/signup-policy.service.ts`).
  - **Implemented (REST and RPC login)**: login lockout with two counters in 15-min windows — 5 failed attempts per email+IP and 30 per email across all IPs (blunts IP rotation) → 429 before the password check. Counted through the ratelimit port, whose Redis adapter runs `INCR`+`EXPIRE` atomically in one script, so no key is left without a TTL; reset on successful login. It fails open when the ratelimit store is unavailable, because a Redis outage must not lock every user out. The per-email counter has the higher threshold (30) and no hard lock, which limits how far an attacker can lock out a victim by failing logins on their email. `apps/backend/src/foundation/auth/services/login-lockout.service.ts`
- [ ] Kubernetes **NetworkPolicies** (`infra/k8s/base/networkpolicy.yaml`): default-deny ingress in the namespace; backend → datastores only; nothing else reaches Mongo/PG/Redis directly
  - Under a CNI that enforces NetworkPolicy every pod is egress-isolated (`allow-dns-egress`); `allow-backend-egress` opens the backend's datastore ports to any destination, so tighten its `to:` with `ipBlock` CIDRs once the addresses are fixed ([deployment.md](deployment.md#network-policy)). The `rpc.` ingress host reaches the backend on 50051 through `allow-backend`, the `admin-rpc.` host on 50071 through `allow-backend-admin`. helm and harbor pods get DNS egress only; neither calls the backend from inside the cluster. Datastores outside the cluster need their own allow-lists for the backend's egress addresses.
- [ ] Internal gRPC authenticates callers with transport-level identity (mTLS/SPIFFE) instead of tokens
  - **Implemented**: one token per caller (`SERVICE_CALLER_TOKENS`), so each internal call is logged with its caller and one caller is revoked alone, and each caller is held to its tenants and its methods (any other call is refused before the handler runs); a user it acts for is proven by that user's forwarded token, and audit rows name the caller; the shared `SERVICE_TOKEN` is accepted (as caller `shared`, any tenant) only while that map is empty, and never in production. A role that opens the internal listener refuses to start with no caller configured. Tokens still travel in a header, which transport identity would replace
- [ ] The admin RPC host is closed to the internet
  - **Implemented**: the `admin-rpc` SecurityPolicy denies by default and admits only its `clientCIDRs` ([deployment.md](deployment.md#gateway)); replace the placeholder network with the office or VPN egress addresses, then check that a call from outside them is refused.
- [ ] Internal admin UIs (mongo-express, pgAdmin, Kibana, Bull Board, Temporal UI, RedisInsight, CH-UI, Metabase, Pulsar Manager, grpcui) NOT exposed publicly
  - **Implemented**: Bull Board (`infrastructure/jobs/adapters/bullmq/bull-board.ts`, `/api/queues`) has no authentication (Express
    middleware, outside the global JWT guard), so it is mounted only in the `all` role (the local single-process backend) outside
    production, and answers only requests from a loopback address without forwarding headers; deployed roles never serve it.
  - Swagger (`/api/docs`) is served whenever `NODE_ENV` is not `production`, and the prod ingress routes all of `api.<domain>/` to
    the backend. Keep `NODE_ENV=production` (set in `infra/k8s/base/backend/config.env` and both overlays) in every
    internet-facing environment.

## Containers & supply chain

- [ ] Containers run as **non-root** with a read-only root FS where possible
  - **Implemented**: `USER 1001` in `apps/backend/Dockerfile`, `USER nextjs` in `apps/frontend/harbor/Dockerfile`. The image for helm (the console) sets no `USER`; its nginx listens on 8080, and Kubernetes runs it as uid 101 (`runAsUser: 101` in `infra/k8s/base/helm/deployment.yaml`); `runAsNonRoot: true`, `readOnlyRootFilesystem: true`, `seccompProfile: RuntimeDefault`, all capabilities dropped and `automountServiceAccountToken: false` in the backend, frontend and harbor deployments under `infra/k8s/base/`.
- [ ] Image scanning (**Trivy**) in CI green, and HIGH findings reviewed locally with `trivy image --severity HIGH <image>`
  - **Implemented**: the `ci.yml` Docker jobs build one backend image per role (matrix `public`, `admin`, `internal`, `realtime`, `worker`, `scheduler`) and the helm, harbor and keys images, and fail only on fixable CRITICAL vulnerabilities (`severity: CRITICAL`, `ignore-unfixed: true`); HIGH findings do not fail CI. The image that is scanned is the image that ships: CI pushes it unchanged (`sha-<commit>`) and `deploy-prod.yml` deploys it by digest, never a rebuild.
- [ ] Dependency audit green for every ecosystem; Dependabot PRs (`.github/dependabot.yml`) triaged
  - **Implemented**: npm: `pnpm audit --prod --audit-level=critical` in the `ci.yml` `backend` and `frontend` jobs. Rust: `cargo deny check advisories bans licenses sources` for both Cargo workspaces (`rust-deny` job; policy in `deny.toml` and `apps/desktop/src-tauri/deny.toml`). Maven: osv-scanner over the runtime-scope SBOM of the Flink job (`flink-audit` job, `.github/scripts/audit-maven.sh`).
  - **Implemented**: `audit.yml` reruns all three every night against the current advisory databases and opens a `dependency-audit` issue on failure (closed by the next clean run), so an advisory published between pushes still alerts.
  - Exceptions are a last resort, after upgrading: each `ignore` in a `deny.toml` and each `IgnoredVulns` in `services/flink/osv-scanner.toml` names its reason and the condition or date that removes it.
  - npm HIGH findings with no upgrade path, which the `critical` gate lets through, are listed here with the same two facts:
    - `decode-uri-component` 0.2.x via `minio` → `query-string@7`: the fixed 0.5 line is ESM-only and `query-string@7` loads it with `require`, so overriding it breaks the MinIO client. Removed when the `objects` adapter stops using the `minio` package.
    - `tar` 7.x via `aerospike` → `@mapbox/node-pre-gyp` (2.0.3, the latest, still asks for `^7.4.0`): the advisories are denial of service while extracting a crafted archive, and `tar` runs only when the Aerospike client installs its prebuilt binary, never on a request. Removed when `node-pre-gyp` moves to `tar` 8.
  - `pnpm.overrides` in the root `package.json` raise vulnerable transitive versions; each entry stays inside the major its dependents ask for (`"pkg@>=N <N.x.y": "^N.x.y"`), because an unbounded `>=` floor resolves to the next major and silently gives a dependency an API it was never built against.
- [x] **SBOM generation automated**: SPDX SBOMs for each backend role image and the helm, harbor and keys images (Syft via `anchore/sbom-action`) uploaded as CI artifacts (`ci.yml` Docker jobs); for every published image the SBOM and the SLSA build provenance are also signed attestations on its digest (`actions/attest-sbom`, `actions/attest-build-provenance`), which `deploy-prod.yml` verifies before deploying
- [x] **Dependency license check automated**: CI fails on GPL-3.0/AGPL-3.0 dependencies (`ci.yml` `licenses` job, `license-checker-rseidelsohn`)
- [ ] Images deployed by digest, pulled from GHCR only, released images never deleted — rollback re-pulls the previous digest
  - **Implemented**: `deploy-prod.yml` pins every image as `name@sha256:...` (the digest CI pushed and attested), so no tag move can change what runs; nothing pushes `latest`. Staging is pinned with the same script, `.github/scripts/pin-images.sh`, by hand; an unpinned overlay names the tag `set-by-deploy`, which no registry has ([deployment.md](deployment.md#overlays)).
- [x] **CI supply chain**: every workflow action pinned to a commit SHA (a tag can be moved to other code), workflow tokens read-only by default (`permissions: contents: read`, write scopes only on the jobs that need them), the Rust toolchain pinned in `rust-toolchain.toml`, every cargo command run with `--locked` and pnpm with `--frozen-lockfile`, tools fetched at run time pinned exactly (`@lhci/cli`; cargo-deny and osv-scanner checksum-verified), and the production deploy gated by the `production` environment (required reviewers, `KUBE_CONFIG` as an environment secret)

## Code & policy

- [ ] SonarCloud quality gate passing (`sonar-project.properties`); CodeQL SAST job green
  - **Implemented**: `sonar.qualitygate.wait=true` — a failing quality gate fails the CI `sonarcloud` job. The scan step is skipped when no `SONAR_TOKEN` secret is set, so it needs that secret and a linked SonarCloud project to run.
  - **Implemented**: the `ci.yml` `codeql` job runs GitHub CodeQL with the `security-and-quality` queries on push/PR to `master` and `develop`.
- [ ] Authorization policy (`apps/backend/policy/authz.rego`) reviewed: default deny, every role→resource→action pair intentional, unit-tested with `opa test` (`authz_test.rego`)
- [ ] Accounts holding `operator` reviewed: the role reaches every tenant's registration and the dead work; it is granted only with database access (`make promote-operator`)
  - **Implemented**: the policy is compiled into the backend images and evaluated in process, so no policy service can be reached, spoofed or down. CI runs `opa check --strict` and `opa test`, rebuilds the module and fails when it differs from the committed one (`policy` job).
  - **Implemented**: an evaluation that cannot answer is `503 SERVICE_UNAVAILABLE`, never a denial and never an allowance; a module that does not load stops boot (`infrastructure/policy/adapters/opa-wasm/opa-wasm-policy.adapter.ts`).
  - **Implemented**: every refusal is audited with who asked, for what and why (`authz.denied` in `logs.audit_log`), and counted by `tropis_authz_decisions_total`.
- [ ] Revocation and suspension hold on every transport
  - **Implemented**: one `TokenVerifier` (`foundation/auth/services/token-verifier.service.ts`) authenticates REST (`JwtAuthGuard`), RPC (the RPC server's authentication interceptor) and the presence handshake: signature and expiry, revocation (`TOKEN_REVOKED_KEY`), a live `active` member record in the token's tenant whose token version equals the token's `tv` claim, and a registered, active tenant. It fails closed with `SERVICE_UNAVAILABLE` when kv, the member lookup or the tenant directory is down. RPC login runs the REST credential path (lockout, account status, active tenant). Refresh and the OAuth code exchange refuse an inactive account or tenant. Realtime connections (event streams and sockets) end at token expiry and are re-verified every 60 s. Opening one is also rate limited per client address, authorized (`realtime:subscribe`, fail closed) and audited (`realtime.connect`), as an RPC is (`transport/pipeline/`).
  - Roles are read from the member record on every verification, the token carries none, and never from the profile cache (a cache refill racing a change could serve old values), so a role or status change applies at once on every process.
  - **Implemented**: a password, email, role or status change bumps the account's token version, which ends its sessions: tokens issued before the change fail verification (`AUTH_TOKEN_REVOKED`), and its refresh tokens are refused (`foundation/user/repositories/`, `foundation/auth/services/auth.service.ts`).
  - **Implemented**: a user changing their own password or email must give the current password (`current_password`, else `403 AUTH_CURRENT_PASSWORD_REQUIRED`), so a stolen session cannot take the account over; an account created through an OAuth provider has none to give (`foundation/user/services/user.service.ts`); a wrong current password counts toward the login lockout through the `CREDENTIAL_ATTEMPTS` port (`kernel/auth/credential-attempts.port.ts`, implemented by `LoginLockoutService`), so a session cannot be used to guess the password.
- [ ] Tenant isolation holds in every store: no default tenant, token tenant authoritative, `X-Tenant-ID` only without a token or matching it, and a fence per store ([architecture.md](architecture.md#multi-tenancy)); conformance suites prove tenant A never reads tenant B
  - The Postgres app user must not be a superuser or hold `BYPASSRLS` outside `withTenant()`, and must be a member of `tropis_tenant_scope` (granted by `infra/postgres/init.sql` / the tenancy migration).
  - **Implemented**: Vault-issued dynamic users (role `tropis-app`, `infra/vault/init.sh`) are created `NOSUPERUSER NOBYPASSRLS` with `GRANT tropis_tenant_scope TO "{{name}}"`. The Vault connection user needs `CREATEROLE` and `tropis_tenant_scope WITH ADMIN OPTION`; the backend never runs as it ([deployment.md](deployment.md#vault-from-the-backend-itself)).
  - **Implemented**: sign-up and login name their tenant with `X-Tenant-ID`, and it must be registered in the tenant directory and active; self sign-up also needs the tenant's `selfSignup` flag. Anonymous callers get one answer whatever the reason, so they cannot probe which tenant ids exist: login answers `AUTH_INVALID_CREDENTIALS` and sign-up `TENANT_SIGNUP_CLOSED`. Tracking ingest and signed ingest accept only a registered, active tenant (for signed requests, the API key's) ([api-conventions.md](api-conventions.md#tenant)). New accounts get the least-privilege `member` role. Keep `selfSignup` off for every tenant whose members an admin adds ([architecture.md](architecture.md#tenant-directory)).
  - OAuth sign-in: the `state` is signed and bound to an HttpOnly `SameSite=Lax` cookie of the browser that started the flow, and the callback hands the console a one-time code (60 s) in the URL fragment instead of a token. The code is bound to a PKCE challenge (`?challenge=` on the start URL) and trades only with its verifier, which only the starting browser holds, and the first exchange attempt spends it.
  - OAuth account pre-hijack: a provider sign-in matches only the account that provider and subject created. When another account already holds the email (password or another provider), the sign-in is refused with `OAUTH_ACCOUNT_EXISTS` and that account is left untouched: there is no email verification, so linking by email would hand the account to whoever registered the address first (`foundation/auth/services/oauth.service.ts`).
- [ ] Input validation global, helmet enabled, transformers strip internal fields from all responses
  - **Implemented**: global `ValidationPipe` with `whitelist: true`, `forbidNonWhitelisted: true`, `transform: true` and `app.use(helmet())` in `apps/backend/src/roles/shared/http.surface.ts`; request bodies capped at 1 MB. Every RPC handler with request fields validates its input through `@RpcValidate` ([api-conventions.md](api-conventions.md#rpc-request-validation)). Avatar uploads are typed from their leading bytes (PNG, JPEG, GIF, WebP; never SVG, which can carry script), and avatar URLs are served with `Content-Disposition: attachment`. Response shaping lives in each module's `transformers/` (e.g. `foundation/user/transformers/user.transformer.ts`).

## Client & SDK (`@tropis/sdk`)

- [ ] **Token storage**: the SDK keeps the access token in memory only
      (`packages/sdk/src/auth/token.ts`), never in `localStorage` or
      `sessionStorage`, and the refresh token is the `HttpOnly` `SameSite=Strict`
      cookie `tropis_rt`, which page script cannot read; refresh and logout are
      CSRF-checked ([api-conventions.md](api-conventions.md#session-cookie)). A
      reload restores the session through the cookie. Keep `COOKIE_SECURE` unset or
      `true` in every internet-facing environment. The client-side `exp` check in
      `getToken()` is UX-only; real validation is server-side.
  - **Implemented — short access-token TTL + refresh rotation**: `JWT_EXPIRES_IN`
    defaults to `15m`, so a stolen access token expires fast. The SDK refreshes on
    401 through one single-flight refresher shared by the Connect RPC and REST
    clients (`packages/sdk/src/auth/refresh.ts`, wired in `packages/sdk/src/api.ts`).
    Refresh tokens are HMAC-signed, Redis holds only a SHA-256 hash of the token id,
    and each refresh deletes the old token, so a rotated token is rejected
    (`foundation/auth/services/auth.service.ts`). The rotation is one kv `del` that
    reports whether the token existed, so two concurrent refreshes with the same
    token cannot both succeed.
  - **Implemented — native sessions**: the Tauri and Capacitor shells keep the
    refresh token in OS secure storage (Keychain, Android Keystore, desktop OS
    keyring) and use `/api/auth/native/*` with `X-Tropis-Client: native`. The
    backend returns a refresh token in a body only to a native session origin
    that is not a configured web origin, so no web page can obtain one, and
    native OAuth returns only to an allow-listed custom scheme
    (`NATIVE_OAUTH_REDIRECTS`)
    ([api-conventions.md](api-conventions.md#native-sessions)). Keep
    `NATIVE_OAUTH_REDIRECTS` to schemes your shells register, and never add a
    native session origin to `CORS_ORIGIN`.
  - **Implemented — strict CSP**: helm's nginx sends a Content-Security-Policy whose
    only inline script is allowed by its hash and whose `connect-src` is rendered
    per build (`apps/frontend/helm/nginx.conf`, `scripts/render-nginx-conf.mjs`);
    harbor sends its own from `apps/frontend/harbor/next.config.mjs`.
    The desktop shell sets its own CSP in `tauri.conf.json`, with `connect-src`
    rendered per build by `apps/desktop/scripts/csp-config.mjs`.
- [ ] **HMAC request signing verified end-to-end**: SDK signer
      (`packages/sdk/src/signing/`) and backend `SignatureGuard`
      (`apps/backend/src/transport/http/guards/signature.guard.ts`) share one canonical string
      (spec in [api-conventions.md](api-conventions.md)), built over the **raw**
      request bytes; the guard enforces a ±300 s timestamp window, an atomic nonce
      claim on the dedup port (300 s, per key id), and compares signatures in constant
      time where the keys are (`REQUEST_SIGNATURES` port). API secrets must never ship to a browser — server-to-server only: the Rust keys service answers only callers with the `x-service-token`, signs no request, and its types are not generated into `@tropis/sdk`.
  - **Implemented**: the SDK and guard unit tests share one test vector
    (`packages/sdk/src/signing/__tests__/signing.test.ts`,
    `apps/backend/src/transport/http/guards/__tests__/signature.guard.spec.ts`). The
    backend E2E (`apps/backend/test/app.e2e-spec.ts`) issues a key, sends a signed
    request, replays it and revokes the key.
- [ ] Partner API keys: an expiry chosen per key, unused ones revoked (`last_used_at`)
  - **Implemented**: keys are records an admin issues, rotates with an overlap and revokes, effective on the next request; each is bound to one tenant and its scopes, and its secret is stored encrypted ([api-conventions.md](api-conventions.md#api-keys)).
- [ ] Audit logging for sensitive actions (logins, permission changes, deletions) shipped to durable storage
  - **Implemented**: `@Audited(...)` handlers (`user.create`, `user.update`, `user.replace`, `user.delete`, `user.manage_roles`, `user.avatar.upload`, `user.internal-lookup`, `api_key.create`, `api_key.rotate`, `api_key.revoke`, `auth.login`, `auth.logout`) write action, actor (for logout, which is public: the access token's user when one is sent, else the refresh token's, `LogoutActorGuard`), tenant, resource, transport, outcome, error and trace id to ClickHouse `logs.audit_log` via `AuditInterceptor` for HTTP and the RPC server's audit interceptor (`common/audit/`). Schema: `infra/clickhouse/init-audit.sql` (2-year TTL), mounted in `infra/docker/docker-compose.yml` as `04-audit.sql` and applied on first ClickHouse start.
- [ ] Backups configured **and restore-tested** (`infra/backup/`): MongoDB, PostgreSQL and ClickHouse; `infra/backup/` excludes MinIO, so mirror its buckets separately with `mc mirror`; Pulsar retention sized for replay
- [ ] Every store's retention as [deployment.md](deployment.md#data-retention) lists it, and a decided purge period for soft-deleted accounts and for the two-year audit and tracking history
  - **Implemented**: TTLs on the outbox, the notification ledger, ClickHouse tables and the dead-letter queue; Pulsar retention and backlog quota in the namespace setup; the daily anonymization of deleted accounts (`DELETED_USER_RETENTION_DAYS`, off until set) and the 13-month tracking TTL (`infra/clickhouse/migrations/004-tracking-retention.sql`, applied by hand). Both wait for a legal confirmation of their periods
- [ ] Alerting on auth failure spikes, rate limiting, 5xx rate, and health-check flaps (Prometheus/Grafana); in Kubernetes, Prometheus scrapes each backend pod's ops port (`:9464/metrics`, NetworkPolicy `allow-backend-ops` admits the `monitoring` namespace only) with `infra/prometheus/prometheus-k8s.yml`
  - **Implemented**: `infra/prometheus/alerts.yml` has `AuthFailureSpike` and `RateLimitingHigh` (from `tropis_errors_total`, error responses by catalog code on HTTP and RPC), the 5xx and RPC server-error rates, `BackendNotScraped`; `alerts-k8s.yml` has `PodReadinessFlapping`, `DeploymentUnavailable`, `BackendRoleNotScraped`, `ContainerRestarting`, `ContainerOOMKilled`, `ContainerMemoryNearLimit` and `HpaAtMaxReplicas` (kube-state-metrics and cAdvisor).
- [ ] Incident contact + vulnerability policy published ([SECURITY.md](../SECURITY.md))
