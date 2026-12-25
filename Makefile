# Tropis Monorepo — developer entrypoints
# Run `make` or `make help` to list targets.

COMPOSE := docker compose -f infra/docker/docker-compose.yml

# k6 runs in a container, so it cannot reach the backend on `localhost`:
# with --network host that is the container's own loopback on macOS/Windows
# Docker Desktop, and every scenario silently failed with "the body is null".
# `host.docker.internal` resolves to the host on Desktop, and --add-host maps
# it to the gateway on Linux, so one target works everywhere.
K6_BASE_URL ?= http://host.docker.internal:3100
K6_OPS_URL ?= http://host.docker.internal:9464
K6_RPC_URL ?= http://host.docker.internal:50051
K6_TENANT_ID ?= dev
K6_DOCKER_ARGS ?= --add-host=host.docker.internal:host-gateway
K6_IMAGE ?= grafana/k6:2.4.0

# The browser suite performs many real sign-ins from one IP (more still with
# E2E_ALL_BROWSERS=1), which trips the production-strength auth rate limit.
# E2E_RATE_LIMIT is the refresh and default limits: every page load refreshes
# the session, and a fast run loads more than 60 pages a minute.
E2E_RATE_LIMIT_AUTH ?= 200
E2E_RATE_LIMIT ?= 1000
E2E_SIGNUP_RATE_LIMIT ?= 1000
# Compose tiers (see the header of infra/docker/docker-compose.yml).
# Core services carry no profile and always start. BACKEND_PROFILES adds every
# capability the backend still requires at boot, so `make up` gives a working
# backend; ALL_PROFILES is every profile in the file.
BACKEND_PROFILES := --profile relational --profile search --profile olap --profile objects --profile workflow --profile secrets --profile kv-scale
ALL_PROFILES := --profile '*'
# One-shot init containers exit when done, which `up --wait` reports as a
# failure, so readiness waits name every other service instead.
COMPOSE_ONESHOTS := vault-init|polaris-bootstrap|polaris-init|lake-tables|cdc-topics|debezium-init
COMPOSE_WAIT_TIMEOUT ?= 300

.DEFAULT_GOAL := help
.PHONY: help start install dev up up-wait up-core up-all up-graph up-kafka up-stream up-lakehouse up-orchestration up-lineage data-tour up-keys up-obs up-tools down logs test test-int test-e2e test-visual test-site load-test load-steps lint build seed promote-admin promote-operator policy tenant-create api-key-create migrate proto backup restore rust-build rust-test android desktop pulsar-tail pulsar-send auth-keys realtime-listen outbox-status outbox-dead outbox-redrive outbox-skip jobs-dlq jobs-dlq-replay messaging-dlq messaging-dlq-redrive projection-rebuild sdk-repl symbolicate wf-demo kind kind-data kind-open kind-down k8s k8s-ui

help: ## Show this help
	@grep -E '^[a-zA-Z0-9_-]+:.*?##' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}'

start: ## From a fresh clone to a console with data: install, datastores, schema, apps, demo data
	./devtools/start.sh

install: ## Install dependencies, build the workspace packages + create local .env files from the examples
	pnpm install
	pnpm -w build:packages
	@test -f apps/backend/.env || (cp apps/backend/.env.example apps/backend/.env && echo "created apps/backend/.env from example")
	@test -f apps/frontend/helm/.env || (cp apps/frontend/helm/.env.example apps/frontend/helm/.env && echo "created apps/frontend/helm/.env from example")

dev: ## Run backend (every role in one process) + frontend in watch mode
	pnpm dev

up-core: ## Start only the core tier (mongodb, redis, pulsar, mailpit); the backend does not boot on it alone yet
	$(COMPOSE) up -d

up: ## Start core + every capability the backend needs today (relational, search, olap, objects, workflow, secrets, kv-scale)
	$(COMPOSE) $(BACKEND_PROFILES) up -d

up-wait: up ## `make up`, then wait until every service is healthy
	$(COMPOSE) $(BACKEND_PROFILES) up -d --wait --wait-timeout $(COMPOSE_WAIT_TIMEOUT) \
	  $$($(COMPOSE) $(BACKEND_PROFILES) config --services | grep -vxE '$(COMPOSE_ONESHOTS)')

up-all: ## Start every profile: all capabilities + stream + keys + observability + tools (needs ~24GB Docker memory)
	$(COMPOSE) $(ALL_PROFILES) up -d

up-graph: ## Start core + Neo4j (graph profile; Browser at http://localhost:7474, Bolt on 7687)
	$(COMPOSE) --profile graph up -d

up-kafka: ## Start core + single-node Kafka in KRaft mode (kafka profile, localhost:9092)
	$(COMPOSE) --profile kafka up -d

up-stream: ## Start core + Flink jobmanager/taskmanager (stream profile; jobs live in services/flink)
	$(COMPOSE) --profile stream up -d

up-lakehouse: ## Start core + the lake: Debezium, Kafka, Flink, Polaris, Trino, object storage, ClickHouse (needs ~11GB Docker memory)
	$(COMPOSE) --profile lakehouse up -d

up-orchestration: ## Start Airflow, the lake's schedule, beside make up-lakehouse (http://localhost:8088)
	$(COMPOSE) --profile orchestration up -d --build

up-lineage: ## The lake with Airflow and Marquez, which draws what was made from what (http://localhost:3300)
	OPENLINEAGE_URL=http://marquez:5000 LINEAGE_OFF=false $(COMPOSE) --profile lakehouse --profile orchestration --profile lineage up -d --build

data-tour: ## Follow one visitor from a click to a chart, through every part of the lake (starts what it needs)
	$(COMPOSE) --profile lakehouse --profile orchestration up -d --build
	$(COMPOSE) --profile tools up -d --build --no-deps superset
	./data/tour.sh

up-keys: ## Build and start core + the Rust keys service (keys profile, :50052)
	$(COMPOSE) --profile keys up -d --build

up-obs: ## Start core + observability profile (otel-collector, jaeger, loki, prometheus, alertmanager, grafana)
	$(COMPOSE) --profile observability up -d

up-tools: ## Start the `make up` stack + tools profile (mongo-express, kibana, pgadmin, redisinsight, temporal-ui, …)
	$(COMPOSE) $(BACKEND_PROFILES) --profile tools up -d

down: ## Stop and remove all compose containers (all profiles)
	$(COMPOSE) $(ALL_PROFILES) down

logs: ## Tail logs from compose services (SERVICE=<name> for one service)
	$(COMPOSE) logs -f $(SERVICE)

test: ## Run unit tests across all packages
	pnpm -r test

test-int: ## Run backend integration suite (Testcontainers — needs Docker only)
	pnpm --filter @tropis/backend test:int

test-visual: ## Every console screen against its committed picture (UPDATE=1 takes new ones)
	./e2e/visual/run.sh $(if $(UPDATE),--update-snapshots)

test-site: ## The built public site in a real browser, without a backend
	pnpm --filter @tropis/harbor build
	pnpm --filter @tropis/e2e exec playwright test -c playwright.site.config.ts

test-e2e: ## Full-stack E2E: compose up + backend + frontend preview + Playwright, then tear down (always, via trap)
	@set -eu; \
	be_pid=; fe_pid=; logs="$${TMPDIR:-/tmp}"; \
	cleanup() { \
	  status=$$?; trap - EXIT INT TERM; \
	  [ -z "$$fe_pid" ] || kill "$$fe_pid" 2>/dev/null || true; \
	  [ -z "$$be_pid" ] || kill "$$be_pid" 2>/dev/null || true; \
	  [ "$$status" -eq 0 ] || [ -z "$$be_pid" ] || { echo "── backend log (last 50 lines) ──"; tail -50 "$$logs/e2e-backend.log" 2>/dev/null || true; }; \
	  $(COMPOSE) $(BACKEND_PROFILES) down; \
	  exit "$$status"; \
	}; \
	trap cleanup EXIT; trap 'exit 130' INT TERM; \
	$(MAKE) --no-print-directory up-wait; \
	test -f apps/backend/.env || cp apps/backend/.env.example apps/backend/.env; \
	pnpm --filter @tropis/backend migrate; \
	pnpm --filter @tropis/backend test:e2e; \
	pnpm --filter @tropis/backend build; \
	pnpm --filter @tropis/helm build; \
	(cd apps/backend && RATE_LIMIT_DEFAULT=$(E2E_RATE_LIMIT) RATE_LIMIT_REFRESH=$(E2E_RATE_LIMIT) RATE_LIMIT_AUTH=$(E2E_RATE_LIMIT_AUTH) SIGNUP_RATE_LIMIT_IP=$(E2E_SIGNUP_RATE_LIMIT) SIGNUP_RATE_LIMIT_TENANT=$(E2E_SIGNUP_RATE_LIMIT) exec node dist/roles/all/main.js) > "$$logs/e2e-backend.log" 2>&1 & be_pid=$$!; \
	echo "Waiting for backend readiness (http://localhost:9464/readyz)…"; \
	ok=0; for i in $$(seq 1 90); do curl -sf http://localhost:9464/readyz >/dev/null 2>&1 && { ok=1; break; }; sleep 2; done; \
	[ "$$ok" -eq 1 ] || { echo "backend never became ready"; exit 1; }; \
	pnpm --filter @tropis/devtools seed; \
	(cd apps/frontend/helm && exec node_modules/.bin/vite preview --port 5173 --strictPort) > "$$logs/e2e-frontend.log" 2>&1 & fe_pid=$$!; \
	ok=0; for i in $$(seq 1 30); do curl -sf http://localhost:5173 >/dev/null 2>&1 && { ok=1; break; }; sleep 1; done; \
	[ "$$ok" -eq 1 ] || { echo "helm preview never answered"; tail -20 "$$logs/e2e-frontend.log"; exit 1; }; \
	pnpm --filter @tropis/e2e exec playwright test

load-test: ## Run k6 load scenarios via docker (stack must be UP: make up + backend on :3100 + make seed; see load/README.md — never point at prod)
	@curl -sf http://localhost:3100/api/health >/dev/null 2>&1 || { echo "Backend not healthy at http://localhost:3100/api/health — start the stack first (make up + backend), see load/README.md"; exit 1; }
	@set -e; for s in health track-ingest login; do \
	  echo "── k6: $$s ──"; \
	  docker run --rm -i $(K6_DOCKER_ARGS) -e BASE_URL=$(K6_BASE_URL) -e OPS_URL=$(K6_OPS_URL) -e TENANT_ID=$(K6_TENANT_ID) $(K6_IMAGE) run - < load/scenarios/$$s.js; \
	done

load-steps: ## Measure how far one instance goes: CALL=event|read, RATES=100,200, STEP_S=15 (the rate limits must be raised; see load/README.md)
	docker run --rm -i $(K6_DOCKER_ARGS) -e BASE_URL=$(K6_BASE_URL) -e RPC_URL=$(K6_RPC_URL) -e OPS_URL=$(K6_OPS_URL) -e TENANT_ID=$(K6_TENANT_ID) \
	  $(foreach v,CALL RATES STEP_S RELAY_OPS_URL,$(if $($(v)),-e $(v)=$($(v)))) $(K6_IMAGE) run --quiet - < load/scenarios/steps.js

lint: ## Lint all packages
	pnpm -r lint

build: ## Build all packages
	pnpm -r build

seed: ## Seed dev data via the running backend (registers tenant dev with self sign-up, admin@example.com as admin, operator@example.com as operator, 20 demo users, 50 analytics events, a week of visits)
	pnpm --filter @tropis/devtools seed

promote-admin: ## Grant the admin role to a user: make promote-admin EMAIL=<email>|USER_ID=<id> [TENANT_ID=dev] (runs against the DB)
	@test -n "$(EMAIL)$(USER_ID)" || { echo "Usage: make promote-admin EMAIL=<email>|USER_ID=<id> [TENANT_ID=dev]"; exit 1; }
	pnpm --filter @tropis/devtools promote admin "$(or $(USER_ID),$(EMAIL))" "$(or $(TENANT_ID),dev)"

promote-operator: ## Grant the platform operator role (every tenant, dead work): make promote-operator EMAIL=<email>|USER_ID=<id> [TENANT_ID=dev] (runs against the DB)
	@test -n "$(EMAIL)$(USER_ID)" || { echo "Usage: make promote-operator EMAIL=<email>|USER_ID=<id> [TENANT_ID=dev]"; exit 1; }
	pnpm --filter @tropis/devtools promote operator "$(or $(USER_ID),$(EMAIL))" "$(or $(TENANT_ID),dev)"

tenant-create: ## Register or update a tenant: make tenant-create ID=<tenant> NAME=<name> [SELF_SIGNUP=true] [STATUS=active|suspended] [REGION=<region>] (admin RPC, as an operator; BOOTSTRAP=true writes the first one to the DB)
	@test -n "$(ID)" || { echo "Usage: make tenant-create ID=<tenant> NAME=<name> [SELF_SIGNUP=true] [STATUS=active|suspended] [REGION=<region>]"; exit 1; }
	BOOTSTRAP=$(BOOTSTRAP) pnpm --filter @tropis/devtools tenant-create "$(ID)" "$(or $(NAME),$(ID))" "$(or $(SELF_SIGNUP),false)" "$(or $(STATUS),active)" "$(REGION)"

# ── Dev tools (devtools/ — CLI tools; map in docs/development.md#dev-tools) ──────────────

pulsar-tail: ## Tail a Pulsar topic live: make pulsar-tail TOPIC=<name> (Ctrl-C to stop)
	@test -n "$(TOPIC)" || { echo "Usage: make pulsar-tail TOPIC=<topic name, e.g. user-events>"; exit 1; }
	@docker inspect -f '{{.State.Running}}' tropis_pulsar 2>/dev/null | grep -q true || { echo "Pulsar container (tropis_pulsar) is not running — start core infra first: make up"; exit 1; }
	docker exec -it tropis_pulsar bin/pulsar-client consume -s "dev-tail-$$$$" -n 0 "$(TOPIC)"

pulsar-send: ## Publish a message: make pulsar-send TOPIC=<name> MSG='{"hello":"world"}'
	@test -n "$(TOPIC)" && test -n "$(MSG)" || { echo "Usage: make pulsar-send TOPIC=<topic> MSG='<json>'"; exit 1; }
	@docker inspect -f '{{.State.Running}}' tropis_pulsar 2>/dev/null | grep -q true || { echo "Pulsar container (tropis_pulsar) is not running — start core infra first: make up"; exit 1; }
	docker exec tropis_pulsar bin/pulsar-client produce -m '$(MSG)' "$(TOPIC)"

api-key-create: ## Issue a partner API key: make api-key-create NAME=<partner> [SCOPES=tracking:write] [DAYS=<n>] [PER_MINUTE=<n>] (prints its secret once; needs `make dev` and `make seed`)
	@test -n "$(NAME)" || { echo "Usage: make api-key-create NAME=<partner> [SCOPES=tracking:write] [DAYS=<n>] [PER_MINUTE=<n>]"; exit 1; }
	@pnpm --silent --filter @tropis/devtools api-key-create "$(NAME)" "$(or $(SCOPES),tracking:write)" "$(or $(DAYS),0)" "$(or $(PER_MINUTE),0)"

auth-keys: ## Print a new set of private keys (JWT_PRIVATE_KEY, JWT_PUBLIC_KEYS, AUTH_HMAC_KEY, API_KEY_SEAL_KEY, USER_DATA_KEY)
	@pnpm --silent --filter @tropis/devtools auth-keys

realtime-listen: ## Print everything the server pushes to the seeded admin: the event stream and who is online
	pnpm --filter @tropis/devtools realtime-listen

outbox-status: ## Outbox snapshot: counts by status + oldest pending/failed rows (needs MongoDB: make up)
	pnpm --filter @tropis/devtools outbox-status

outbox-dead: ## List DEAD outbox rows (each blocks its aggregate until redriven or skipped; this and the next seven need `make dev` and `make seed`)
	pnpm --filter @tropis/devtools outbox-dead list

outbox-redrive: ## Put DEAD outbox rows back to pending: make outbox-redrive ID=<row id> | AGGREGATE=<id>
	@test -n "$(ID)$(AGGREGATE)" || { echo "Usage: make outbox-redrive ID=<row id> | AGGREGATE=<aggregate id>"; exit 1; }
	ID=$(ID) AGGREGATE=$(AGGREGATE) pnpm --filter @tropis/devtools outbox-dead redrive

outbox-skip: ## Give up DEAD outbox rows so their aggregate flows again: make outbox-skip ID=<row id> | AGGREGATE=<id>
	@test -n "$(ID)$(AGGREGATE)" || { echo "Usage: make outbox-skip ID=<row id> | AGGREGATE=<aggregate id>"; exit 1; }
	ID=$(ID) AGGREGATE=$(AGGREGATE) pnpm --filter @tropis/devtools outbox-dead skip

jobs-dlq: ## List dead-lettered jobs
	pnpm --filter @tropis/devtools jobs-dlq list

jobs-dlq-replay: ## Replay one dead-lettered job: make jobs-dlq-replay ID=<dlq job id>
	@test -n "$(ID)" || { echo "Usage: make jobs-dlq-replay ID=<dlq job id>"; exit 1; }
	ID=$(ID) pnpm --filter @tropis/devtools jobs-dlq replay

messaging-dlq: ## List dead-lettered messages: make messaging-dlq TOPIC=<topic> SUB=<subscription>
	@test -n "$(TOPIC)" && test -n "$(SUB)" || { echo "Usage: make messaging-dlq TOPIC=<topic> SUB=<subscription>"; exit 1; }
	TOPIC=$(TOPIC) SUB=$(SUB) pnpm --filter @tropis/devtools messaging-dlq list

messaging-dlq-redrive: ## Republish dead-lettered messages: make messaging-dlq-redrive TOPIC=<topic> SUB=<subscription> [COUNT=n]
	@test -n "$(TOPIC)" && test -n "$(SUB)" || { echo "Usage: make messaging-dlq-redrive TOPIC=<topic> SUB=<subscription> [COUNT=n]"; exit 1; }
	TOPIC=$(TOPIC) SUB=$(SUB) COUNT=$(or $(COUNT),1) pnpm --filter @tropis/devtools messaging-dlq redrive

projection-rebuild: ## Write a read model again from MongoDB: make projection-rebuild PROJECTION=user-search|user-similarity|membership-graph [TENANT=<id>]
	@test -n "$(PROJECTION)" || { echo "Usage: make projection-rebuild PROJECTION=user-search|user-similarity|membership-graph [TENANT=<id>]"; exit 1; }
	PROJECTION=$(PROJECTION) TENANT=$(TENANT) pnpm --filter @tropis/devtools projection-rebuild

wf-demo: ## Demo the Temporal onboarding workflow (add CRASH=1 for the crash-recovery version)
	@cd apps/backend && ./scripts/temporal-demo.sh $(if $(CRASH),--crash,)

sdk-repl: ## Node REPL with the @tropis/sdk facade preloaded + logged in (needs make up + make dev + make seed)
	@curl -sf http://localhost:3100/api/health >/dev/null 2>&1 || { echo "Backend not healthy at http://localhost:3100/api/health — start it first: make up && make dev"; exit 1; }
	pnpm --filter @tropis/devtools sdk-repl

symbolicate: ## Source lines of a console error's stack, read from stdin: pbpaste | make symbolicate [MAPS=<dir>]
	@MAPS="$(MAPS)" pnpm --silent --filter @tropis/devtools symbolicate

# ── Local Kubernetes (kind) — visualise the cluster ──────────────────────────
K8S_CTX ?= kind-tropis
K8S_NS  ?= tropis

kind: ## Build every image and run the whole of Tropis in a local kind cluster (needs `make up`; then: make kind-open)
	set -e; for role in $$(jq -r '.roles | keys[]' apps/backend/roles.json); do \
	  docker build -f apps/backend/Dockerfile --target role --build-arg ROLE=$$role -t tropis/backend-$$role:local .; \
	done
	set -e; for app in helm harbor; do docker build -f apps/frontend/$$app/Dockerfile -t tropis/$$app:local .; done
	./infra/kind/kind.sh up

kind-data: ## The data platform in the kind cluster, on the stores of `make up-lakehouse` (about 9 GB more)
	set -e; for app in airflow spark superset; do docker build -f data/$$app/Dockerfile -t tropis/lake-$$app:local data; done
	docker build -f services/flink/Dockerfile -t tropis/lake-flink:local .
	./infra/kind/kind.sh data

kind-open: ## The kind cluster's console on http://localhost:8087 and site on :8089, until Ctrl-C
	./infra/kind/kind.sh forward

kind-down: ## Delete the kind cluster
	./infra/kind/kind.sh down

k8s: ## k9s — terminal UI for the local kind cluster (auto-installs via brew)
	@kubectl config get-contexts $(K8S_CTX) >/dev/null 2>&1 || { echo "No '$(K8S_CTX)' context — create it first: make kind && kind export kubeconfig --name tropis"; exit 1; }
	@command -v k9s >/dev/null 2>&1 || { echo "Installing k9s…"; brew install k9s; }
	k9s --context $(K8S_CTX) -n $(K8S_NS)

k8s-ui: ## Headlamp — browser/desktop UI for the kind cluster (auto-installs via brew cask)
	@kubectl config get-contexts $(K8S_CTX) >/dev/null 2>&1 || { echo "No '$(K8S_CTX)' context — create it first: make kind && kind export kubeconfig --name tropis"; exit 1; }
	@ls -d /Applications/Headlamp.app >/dev/null 2>&1 || { echo "Installing Headlamp…"; brew install --cask headlamp; }
	@echo "Opening Headlamp — pick the '$(K8S_CTX)' context in the app (namespace: $(K8S_NS))."
	@open -a Headlamp

proto: ## Regenerate the protobuf + Connect types (buf generate → packages/sdk/src/gen and apps/backend/src/gen) and the partner OpenAPI (docs/api)
	packages/sdk/node_modules/.bin/buf generate
	packages/sdk/node_modules/.bin/buf generate --template buf.gen.openapi.yaml

policy: ## Test the authorization rules (apps/backend/policy) and compile them to the Wasm the backend embeds (needs Docker)
	apps/backend/policy/build.sh

rust-build: ## Build the Rust services (Cargo workspace at the repo root)
	@command -v cargo >/dev/null 2>&1 || { echo "cargo not found — install the Rust toolchain via https://rustup.rs (then: . \$$HOME/.cargo/env)"; exit 1; }
	cargo build --locked --release --workspace

rust-test: ## Test the Rust services (fmt + clippy + tests, incl. the shared HMAC vector)
	@command -v cargo >/dev/null 2>&1 || { echo "cargo not found — install the Rust toolchain via https://rustup.rs (then: . \$$HOME/.cargo/env)"; exit 1; }
	cargo fmt --check && cargo clippy --locked --workspace --all-targets -- -D warnings && cargo test --locked --workspace

android: ## Build web app + sync into the Capacitor Android project (then open in Android Studio)
	pnpm --filter @tropis/helm build:release
	pnpm --filter @tropis/helm cap:sync android
	@echo ""
	@echo "Android project synced (apps/frontend/helm/android/)."
	@echo "Compile/run needs Android Studio + SDK: pnpm --filter @tropis/helm cap:android"
	@echo "Device builds: point VITE_* in apps/frontend/helm/.env at your LAN IP first — see docs/deployment.md#build-time-endpoints"

desktop: ## Build the Tauri desktop app (.app/.dmg/.exe/.deb under apps/desktop/src-tauri/target/)
	@command -v cargo >/dev/null 2>&1 || { echo "cargo not found — install the Rust toolchain via https://rustup.rs (then: . \$$HOME/.cargo/env)"; exit 1; }
	# `bundle` is the packaging script; the workspace's plain `build` is
	# --no-bundle so `pnpm -r build` does not need per-OS installer tooling.
	pnpm --filter @tropis/desktop run bundle

migrate: ## Bring MongoDB, PostgreSQL, ClickHouse and Neo4j to the current schema (STATUS=1 only lists)
	pnpm --filter @tropis/backend migrate $(if $(STATUS),status)

backup: ## Dump MongoDB + PostgreSQL + ClickHouse to ./backups/<timestamp>/ (see infra/backup/backup.sh)
	./infra/backup/backup.sh

restore: ## Restore from a backup: make restore TS=<timestamp> (destructive, prompts for confirmation)
	./infra/backup/restore.sh $(TS)
