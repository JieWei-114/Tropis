/**
 * Architecture rules for apps/backend — enforces the layering documented in
 * docs/project-structure.md. Run locally with `pnpm lint:arch`.
 *
 * Tiers:        kernel/ (depends on nothing) → infrastructure/ (outbound
 *               capabilities), transport/ (inbound: rpc, http, realtime),
 *               common/ (cross-cutting) → foundation/ → features/ (product
 *               features); roles/ compose them. Nothing depends on a tier
 *               above it, and features never depend on each other.
 * Layering:     controllers/, gateways/, processors/ → services/ →
 *               repositories/ → schemas/
 * Capabilities: business code depends on src/infrastructure/<capability>/
 *               <capability>.port.ts (interface + DI token). Technology lives
 *               in src/infrastructure/<capability>/adapters/<tech>/, and
 *               driver clients shared by several adapters live in
 *               src/infrastructure/connections/<tech>/.
 * Drivers:      only adapters and connections import driver packages at
 *               runtime. Type-only imports (`import type …`) are allowed
 *               outside ports, for annotations.
 */

// Driver packages: the technology behind a capability port.
/** The deployable roles and what each may reach (roles.json). */
const { roles: ROLES } = require('./roles.json');
const ROLE_NAMES = Object.keys(ROLES).join('|');

const DRIVER_PACKAGES =
  'node_modules/(' +
  [
    'mongoose',
    '@nestjs/mongoose',
    'ioredis',
    'pulsar-client',
    'kafkajs',
    '@clickhouse/client',
    '@elastic/elasticsearch',
    '@nestjs/elasticsearch',
    'aerospike',
    'pg',
    'typeorm',
    '@nestjs/typeorm',
    'minio',
    '@temporalio/[^/]+',
    'neo4j-driver',
    'nodemailer',
    'bullmq',
    '@nestjs/bullmq',
    '@bull-board/[^/]+',
    'node-vault',
    'socket.io',
    '@socket.io/redis-adapter',
    '@socket.io/redis-emitter',
    // Cryptography: business code uses the ports in infrastructure/crypto.
    'bcrypt',
    '@open-policy-agent/opa-wasm',
    '@node-rs/argon2',
    'jose',
  ].join('|') +
  ')(/|$)';

const MONGOOSE = 'node_modules/(mongoose|@nestjs/mongoose)(/|$)';
const TEMPORAL_WORKFLOW_SDK = 'node_modules/@temporalio/workflow(/|$)';

const TEST_FILES = '(__tests__|\\.spec\\.ts$|\\.e2e-spec\\.ts$)';
/** Unit tests next to the code; test/ is analysed (foundation-tests-not-into-features). */
const SRC_TEST_FILES = '^src/.*(__tests__/|\\.spec\\.ts$)';
/** Integration tests of one product feature, captured as $1. */
const FEATURE_TESTS = '^test/integration/features/([^/]+)/';

const ADAPTERS = '^src/infrastructure/[^/]+/adapters/';
const CONNECTIONS = '^src/infrastructure/connections/';

/** Business code: foundation modules and product features. */
const BUSINESS = '^src/(foundation|features)/';
/** A module's or feature's own folder, captured as $1. */
const UNIT = '^src/(?:foundation|features)/([^/]+)/';

/** Inbound transports: controllers, gateways, processors. */
const TRANSPORTS =
  '^src/(foundation|features)/[^/]+/(controllers|gateways|processors)/';

/** What only the worker role runs: consumers, job and workflow workers, the relay. */
const BACKGROUND_WORK = [
  '/processors/',
  '\\.processor\\.ts$',
  '\\.job\\.ts$',
  '/workflows/',
  '\\.workflow\\.ts$',
  '^src/infrastructure/outbox/outbox-relay\\.module\\.ts$',
  '^src/infrastructure/outbox/outbox\\.relay\\.ts$',
  '^src/infrastructure/jobs/jobs-workers\\.module\\.ts$',
  '^src/infrastructure/jobs/adapters/bullmq/bullmq-workers\\.',
  '^src/infrastructure/workflow/workflow-worker\\.module\\.ts$',
  '^src/infrastructure/workflow/adapters/temporal/temporal-worker\\.service\\.ts$',
];

/** Inbound APIs: HTTP controllers, RPC handlers, WebSocket gateways, the RPC server. */
const INBOUND_API = [
  '/controllers/',
  '\\.controller\\.ts$',
  '/gateways/',
  '\\.gateway\\.ts$',
  '^src/transport/rpc/',
];

const DASHBOARD = [
  '^src/infrastructure/jobs/jobs-dashboard\\.module\\.ts$',
  '^src/infrastructure/jobs/adapters/bullmq/(bull-board|bullmq-dashboard)',
];

/** The RPC handlers of one tier, by file name (`-admin`, `-internal`). */
const TIER_HANDLERS = {
  'rpc-admin': '-admin\\.rpc\\.controller\\.ts$',
  'rpc-internal': '-internal\\.rpc\\.controller\\.ts$',
};

/**
 * The rule for one role (roles.json): a role without background work may not
 * reach consumers, job or workflow workers or the relay; one without crons no
 * *.schedule.ts; one without a public inbound API no controllers or gateways
 * (an RPC-only role keeps its own tier's handlers and the RPC server); none
 * another tier's handlers, or the operator UI, which only `all` runs.
 */
function roleLimits(name, role) {
  const inbound = new Set(role.inbound);
  const publicApi = ['http', 'rpc-public', 'realtime'].some((t) =>
    inbound.has(t),
  );
  const tiers = Object.keys(TIER_HANDLERS).filter((t) => inbound.has(t));
  const path = [...DASHBOARD];
  let pathNot;
  if (!role.background) path.push(...BACKGROUND_WORK);
  if (!role.crons) path.push('\\.schedule\\.ts$');
  if (publicApi) {
    for (const [tier, handlers] of Object.entries(TIER_HANDLERS)) {
      if (!inbound.has(tier)) path.push(handlers);
    }
  } else if (tiers.length > 0) {
    path.push(
      '/controllers/',
      '\\.controller\\.ts$',
      '/gateways/',
      '\\.gateway\\.ts$',
    );
    pathNot = [
      ...tiers.map((t) => TIER_HANDLERS[t]),
      '^src/foundation/health/controllers/health\\.rpc\\.controller\\.ts$',
    ];
  } else {
    path.push(...INBOUND_API);
  }
  return {
    name: `role-${name}-limits`,
    severity: 'error',
    comment:
      `The ${name} role serves ${role.inbound.join(', ') || 'no inbound traffic'}` +
      `${role.background ? ', runs background work' : ''}` +
      `${role.crons ? ', triggers crons' : ''}` +
      ' (roles.json), and reaches nothing else.',
    from: { path: `^src/roles/${name}/` },
    to: { path, ...(pathNot ? { pathNot } : {}), reachable: true },
  };
}

module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment:
        'Circular dependencies make modules impossible to reason about or extract.',
      from: {},
      to: { circular: true, dependencyTypesNot: ['type-only'] },
    },

    // ── Tiers: foundation never depends on what is built on it ──
    // ── Layers (D-08, src/<layer>/README.md) ──
    {
      name: 'kernel-depends-on-nothing',
      severity: 'error',
      comment:
        'kernel/ (tenant context, keyspace, errors, logging, redaction) is what ' +
        'everything else stands on, so it imports nothing else in src/.',
      from: { path: '^src/kernel/' },
      to: { path: '^src/', pathNot: '^src/kernel/' },
    },
    {
      name: 'infrastructure-outbound-only',
      severity: 'error',
      comment:
        'infrastructure/ is the way out (stores, brokers, providers): it never ' +
        'reaches the inbound transports, cross-cutting services, business code or roles.',
      from: { path: '^src/infrastructure/' },
      to: { path: '^src/(transport|common|foundation|features|roles)/' },
    },
    {
      name: 'foundation-not-into-business',
      severity: 'error',
      comment:
        'Capabilities (infrastructure/), cross-cutting code (common/) and config/ are ' +
        'the foundation every product builds on: they never import a foundation module ' +
        'or a product feature, so neither can be removed or swapped without them noticing. ' +
        'Product flows register into the foundation (JobsModule.forFeature, ' +
        'WorkflowModule.forFeature, @Authorize resources, metric providers) instead.',
      from: {
        path: '^src/(kernel|infrastructure|common|transport|config)/',
        pathNot: TEST_FILES,
      },
      to: { path: BUSINESS },
    },
    {
      name: 'foundation-tests-not-into-features',
      severity: 'error',
      comment:
        'The suites under test/ prove the foundation; deleting src/features/<name> must ' +
        'leave them intact. A test that exercises a feature lives under ' +
        'test/integration/features/<name>/ and goes with the feature.',
      from: { path: '^test/', pathNot: FEATURE_TESTS },
      to: { path: '^src/features/' },
    },
    {
      name: 'feature-tests-only-into-own-feature',
      severity: 'error',
      comment:
        'A feature test folder is removed with its feature, so it reaches no other feature.',
      from: { path: FEATURE_TESTS },
      to: { path: '^src/features/', pathNot: '^src/features/$1/' },
    },
    {
      name: 'modules-not-into-features',
      severity: 'error',
      comment:
        'Foundation modules (src/foundation/) run in every product; a product feature ' +
        '(src/features/) is optional. A foundation module importing a feature could ' +
        'not boot without it, so removing the feature would break the foundation.',
      from: { path: '^src/foundation/' },
      to: { path: '^src/features/' },
    },
    {
      name: 'no-cross-feature-imports',
      severity: 'error',
      comment:
        'Features are independent: removing one never touches another. A contract two ' +
        'features share (an event) lives in @tropis/shared; a capability both need is ' +
        'imported by each.',
      from: { path: '^src/features/([^/]+)/' },
      to: { path: '^src/features/', pathNot: '^src/features/$1/' },
    },
    {
      name: 'units-use-public-surface',
      severity: 'error',
      comment:
        'A module or feature reaches another unit only through its public surface: the ' +
        "unit's *.module.ts files and its services/, constants/, interfaces/ and dto/. " +
        'Everything else (repositories, schemas, transports, CQRS internals) may change ' +
        'without notice. Which units may reach which is the tier rules above.',
      from: { path: '^src/(foundation|features)/([^/]+)/' },
      to: {
        path: '^src/(foundation|features)/',
        pathNot: [
          '^src/$1/$2/',
          '^src/(foundation|features)/[^/]+/([^/]+\\.module\\.ts$|(services|constants|interfaces|dto)/)',
        ],
      },
    },
    // ── Inside a unit: transports → services → repositories → schemas ──
    {
      name: 'no-upward-layer-imports',
      severity: 'error',
      comment:
        'Inside a unit the layers point down: transports (controllers, gateways, ' +
        'processors) use services, services use repositories, repositories use ' +
        'schemas. A lower layer importing a higher one ties storage to the transport.',
      from: {
        path: '^src/(foundation|features)/([^/]+)/(services|repositories|schemas|commands|queries)/',
      },
      to: {
        path: [
          '^src/$1/$2/(controllers|gateways|processors)/',
          '^src/$1/$2/(services|commands|queries)/',
        ],
        pathNot: '^src/$1/$2/(services|commands|queries)/',
      },
    },
    {
      name: 'storage-not-into-services',
      severity: 'error',
      comment:
        'Repositories and schemas are the storage layer: they never call back into ' +
        "the unit's services, commands or queries.",
      from: {
        path: '^src/(foundation|features)/([^/]+)/(repositories|schemas)/',
      },
      to: { path: '^src/$1/$2/(services|commands|queries)/' },
    },
    {
      name: 'services-not-into-schemas',
      severity: 'error',
      comment:
        'Services reach storage through repositories; a schema import (other than ' +
        'its types) lets a service query the model directly.',
      from: {
        path: '^src/(foundation|features)/([^/]+)/(services|commands|queries)/',
      },
      to: {
        path: '^src/$1/$2/schemas/',
        dependencyTypesNot: ['type-only'],
      },
    },

    // ── Layering inside a module or feature ──
    {
      name: 'transports-not-into-repositories-or-schemas',
      severity: 'error',
      comment:
        'Controllers, gateways and processors are thin: parse input, call a service, ' +
        'return a DTO. They never import a repository or a schema — go through services/. ' +
        'Domain enums transports need live in constants/ for this reason.',
      from: { path: TRANSPORTS },
      to: { path: '^src/(foundation|features)/[^/]+/(repositories|schemas)/' },
    },
    {
      name: 'no-cross-unit-repositories-or-schemas',
      severity: 'error',
      comment:
        "Cross-module access goes through the other module's services (or events) — " +
        'never its repositories/ or schemas/.',
      from: { path: UNIT },
      to: {
        path: '^src/(?:foundation|features)/([^/]+)/(repositories|schemas)/',
        pathNot: [
          '^src/foundation/$1/(repositories|schemas)/',
          '^src/features/$1/(repositories|schemas)/',
        ],
      },
    },

    // ── Capabilities and drivers ──
    {
      name: 'only-adapters-import-drivers',
      severity: 'error',
      comment:
        'A driver package is technology, so only capability adapters and shared ' +
        'connections import it at runtime; everything else injects a port by its DI ' +
        'token. Type-only imports (import type) are fine for annotations. ' +
        'mongoose/@nestjs/mongoose are governed by mongoose-only-in-persistence; ' +
        'workflow definitions by workflow-sdk-only-in-workflows.',
      from: {
        path: '^src',
        pathNot: [ADAPTERS, CONNECTIONS, TEST_FILES],
      },
      to: {
        path: DRIVER_PACKAGES,
        pathNot: [MONGOOSE, TEMPORAL_WORKFLOW_SDK],
        dependencyTypesNot: ['type-only'],
      },
    },
    {
      name: 'mongoose-only-in-persistence',
      severity: 'error',
      comment:
        'The one driver allowed outside adapters: repositories are the documents adapter ' +
        'layer of their module (a query-shaped port would only re-implement the ODM), so ' +
        'mongoose stays in repositories/, schemas/ and the outbox, and a ' +
        '*.module.ts registers its schemas with MongooseModule.forFeature. Services and ' +
        'commands open transactions through DocumentsPort.withTransaction, never a ' +
        'Mongoose connection or session.',
      from: {
        path: '^src',
        pathNot: [
          ADAPTERS,
          CONNECTIONS,
          TEST_FILES,
          '^src/(foundation|features)/[^/]+/(repositories|schemas)/',
          '^src/(foundation|features)/[^/]+/[^/]+\\.module\\.ts$',
          '^src/infrastructure/outbox/outbox\\.(schema|service|module)\\.ts$',
        ],
      },
      to: { path: MONGOOSE, dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'workflow-sdk-only-in-workflows',
      severity: 'error',
      comment:
        'Workflow definitions run inside the workflow engine and are written against its ' +
        'SDK, so a *.workflow.ts file may import @temporalio/workflow; nothing else ' +
        'outside the workflow adapter may.',
      from: {
        path: '^src',
        pathNot: [ADAPTERS, TEST_FILES, '\\.workflow\\.ts$'],
      },
      to: { path: TEMPORAL_WORKFLOW_SDK },
    },
    {
      name: 'ports-have-no-driver-types',
      severity: 'error',
      comment:
        'A port is the contract every adapter implements, so it names domain types ' +
        'only — not even a type-only import of a driver. Applies to every *.port.ts, ' +
        'in infrastructure/ and common/.',
      from: { path: '\\.port\\.ts$' },
      to: { path: DRIVER_PACKAGES },
    },
    {
      name: 'business-not-into-capability-adapters',
      severity: 'error',
      comment:
        'Business code depends on a capability port (<capability>.port.ts) and its DI ' +
        'token, never on an adapter: the adapter is chosen by configuration in the ' +
        "capability's module, so importing one bypasses that choice.",
      from: { path: '^src/(foundation|features|common|kernel|transport)/' },
      to: { path: ADAPTERS },
    },
    {
      name: 'business-not-into-connections',
      severity: 'error',
      comment:
        'Shared driver clients (src/infrastructure/connections/) exist for adapters. ' +
        'Business code reaching one bypasses the port it should use.',
      from: { path: '^src/(foundation|features|common|kernel|transport)/' },
      to: { path: CONNECTIONS },
    },
    {
      name: 'connections-only-from-adapters',
      severity: 'error',
      comment:
        'Within infrastructure, a connection is used by adapters, by the capability ' +
        'modules that import it for their adapter and by other connections — never by ' +
        'ports or capability clients.',
      from: {
        path: '^src/infrastructure/',
        pathNot: [
          ADAPTERS,
          CONNECTIONS,
          '^src/infrastructure/[^/]+/[^/]+\\.module\\.ts$',
          TEST_FILES,
        ],
      },
      to: { path: CONNECTIONS },
    },

    // ── Roles (src/roles/<role>/): each root reaches only what it runs ──
    {
      name: 'roles-are-composition-roots',
      severity: 'error',
      comment:
        'A role root composes building blocks; nothing outside src/roles/ (the ' +
        'roots and their entry points) imports it, so a feature can never pull a whole role in.',
      from: { path: '^src/', pathNot: '^src/roles/' },
      to: { path: '^src/roles/' },
    },
    {
      name: 'roles-import-no-other-role',
      severity: 'error',
      comment:
        'A role reaches shared building blocks (src/roles/shared/), modules and ' +
        'features, never another role: only the `all` root (roles/all/all.module.ts, ' +
        'not in roles.json) combines them.',
      from: { path: `^src/roles/(${ROLE_NAMES})/` },
      to: {
        path: `^src/roles/(${ROLE_NAMES})/`,
        pathNot: '^src/roles/$1/',
      },
    },
    // One rule per role, derived from roles.json: what its root may not
    // reach given the traffic it serves (inbound), whether it runs
    // background work and whether it triggers crons.
    ...Object.entries(ROLES).map(([name, role]) => roleLimits(name, role)),
    {
      name: 'token-issuer-only-where-people-sign-in',
      severity: 'error',
      comment:
        'Issuing sessions needs the private signing key. A role that only checks ' +
        'tokens loads token-verifier.module.ts, which holds public keys.',
      from: { path: '^src/roles/(?!public/|all/|shared/)[^/]+/' },
      to: {
        path: '^src/infrastructure/crypto/token-signer\\.module\\.ts$',
        reachable: true,
      },
    },
    {
      name: 'passwords-only-in-identity',
      comment:
        'foundation/identity alone hashes and checks passwords; other units ask ' +
        'CredentialsService and never hold a hash.',
      severity: 'error',
      from: { path: BUSINESS, pathNot: '^src/foundation/identity/' },
      to: {
        path: '^src/infrastructure/crypto/(password-hasher\\.port|crypto\\.module)\\.ts$',
      },
    },
    {
      name: 'crons-only-in-schedules',
      severity: 'error',
      comment:
        'A cron runs wherever its provider is loaded, so @nestjs/schedule is used only ' +
        'by *.schedule.ts files and by the scheduler root, which registers ScheduleModule; ' +
        'only the scheduler role imports either.',
      from: {
        path: '^src/',
        pathNot: [
          '\\.schedule\\.ts$',
          '^src/roles/scheduler/scheduler\\.module\\.ts$',
          TEST_FILES,
        ],
      },
      to: { path: 'node_modules/@nestjs/schedule(/|$)' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: SRC_TEST_FILES },
    tsPreCompilationDeps: true, // needed to see (and classify) type-only imports
    tsConfig: { fileName: 'tsconfig.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      mainFields: ['module', 'main', 'types', 'typings'],
    },
  },
};
