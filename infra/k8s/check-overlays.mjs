// Checks what no single manifest shows, on the rendered prod and staging
// overlays: does it all fit at full scale, do the two share nothing, and does
// a local cluster route like them?
//
//   kubectl kustomize infra/k8s/overlays/prod    | yq ea -o=json '[.]' > prod.json
//   kubectl kustomize infra/k8s/overlays/staging | yq ea -o=json '[.]' > staging.json
//   kubectl kustomize infra/k8s/overlays/local-kind | yq ea -o=json '[.]' > local.json
//   node infra/k8s/check-overlays.mjs prod.json staging.json local.json
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// What each environment's databases accept (`maxIncomingConnections`,
// `max_connections`, or the plan of a managed one). ← replace with yours.
const DATABASE_CONNECTIONS = {
  prod: { mongodb: 16000, postgres: 1000 },
  staging: { mongodb: 4000, postgres: 400 },
};

// Defaults of apps/backend/src/config/env (one pool per process).
const POOLS = {
  mongodb: ['MONGODB_MAX_POOL_SIZE', 256],
  postgres: ['POSTGRES_POOL_MAX', 20],
};

const UNITS = { m: 1e-3, Ki: 2 ** 10, Mi: 2 ** 20, Gi: 2 ** 30 };
const quantity = (text = '0') => {
  const [, number, unit] = /^([\d.]+)(m|Ki|Mi|Gi)?$/.exec(String(text)) ?? [];
  if (number === undefined) throw new Error(`cannot read quantity ${text}`);
  return Number(number) * (UNITS[unit] ?? 1);
};
const mi = (bytes) => `${Math.ceil(bytes / UNITS.Mi)}Mi`;

const here = dirname(fileURLToPath(import.meta.url));
// The tools the cluster lets run beside our own images.
const TOOLS = [
  .../\[([^\]]*)\]/
    .exec(
      readFileSync(join(here, 'cluster/known-images.yaml'), 'utf8').split(
        'name: tools',
      )[1],
    )[1]
    .matchAll(/'([^']+)'/g),
].map(([, name]) => name);

const ISSUER = 'cert-manager.io/cluster-issuer';
// The pod that answers an HTTP-01 challenge, as cert-manager makes it.
const ACME_SOLVER = {
  image: 'quay.io/jetstack/cert-manager-acmesolver',
  label: 'acme.cert-manager.io/http01-solver',
  port: 8089,
};

// The keys that have an owner and an age limit, or a reason to have neither.
const ROTATION = new Set(
  readFileSync(join(here, 'components/external-secrets/rotation.txt'), 'utf8')
    .split('\n')
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => line.split(/\s+/)[0]),
);

// What a component reads that not every environment includes.
const OPTIONAL = new Set(
  [
    ...readFileSync(
      join(here, 'components/neo4j/external-secret.yaml'),
      'utf8',
    ).matchAll(/property: (\S+)/g),
  ].map(([, key]) => key),
);

const problems = [];
const configs = {};
const routes = {};

/** Each route's paths, Services and timeouts, whatever host it is on. */
const routesOf = (objects) =>
  Object.fromEntries(
    objects
      .filter((o) => o.kind === 'HTTPRoute')
      .map((r) => [r.metadata.name, JSON.stringify(r.spec.rules)]),
  );

function check(env, objects) {
  routes[env] = routesOf(objects);
  const of = (kind) => objects.filter((o) => o.kind === kind);
  const config = of('ConfigMap').find((c) =>
    c.metadata.name.startsWith('backend-config'),
  ).data;
  configs[env] = config;

  const fromVault = new Set(
    of('ExternalSecret').flatMap((e) =>
      e.spec.data.map((d) => d.remoteRef.property).filter(Boolean),
    ),
  );
  for (const key of fromVault.difference(ROTATION)) {
    problems.push(`${env}: ${key} has no line in rotation.txt`);
  }
  if (env === 'prod') {
    for (const key of ROTATION.difference(fromVault).difference(OPTIONAL)) {
      problems.push(`rotation.txt: nothing reads ${key} from Vault`);
    }
  }

  // The sites are the same image everywhere; only these values say which
  // environment it calls. Each must be a host this environment's Gateway serves.
  const hosts = new Set(
    of('Gateway').flatMap((g) => g.spec.listeners.map((l) => l.hostname)),
  );
  for (const name of ['helm-config', 'harbor-config']) {
    const { data } = of('ConfigMap').find((c) =>
      c.metadata.name.startsWith(name),
    );
    for (const [key, value] of Object.entries(data)) {
      if (!key.endsWith('_URL') || !value) continue;
      const { hostname } = new URL(value);
      // No dot: a Service of the cluster, which has no route.
      if (hostname.includes('.') && !hosts.has(hostname)) {
        problems.push(
          `${env}: ${name} ${key} is ${value}, which its Gateway does not serve`,
        );
      }
    }
    if (data.VITE_SITE_URL && data.VITE_SITE_URL !== config.CORS_ORIGIN) {
      problems.push(
        `${env}: the console runs on ${data.VITE_SITE_URL}, but CORS_ORIGIN is ${config.CORS_ORIGIN}`,
      );
    }
  }

  // Pods of a Deployment at its autoscaler's maximum, plus those a rolling update
  // adds (maxSurge, 25 % rounded up unless it is recreated).
  const maximum = new Map([
    ...of('HorizontalPodAutoscaler').map((h) => [
      h.spec.scaleTargetRef.name,
      h.spec.maxReplicas,
    ]),
    ...of('ScaledObject').map((o) => [
      o.spec.scaleTargetRef.name,
      o.spec.maxReplicaCount,
    ]),
  ]);
  const workloads = [
    ...of('Deployment').map((d) => {
      const pods = maximum.get(d.metadata.name) ?? d.spec.replicas ?? 1;
      const surge =
        d.spec.strategy?.type === 'Recreate' ? 0 : Math.ceil(pods / 4);
      return {
        name: d.metadata.name,
        pods: pods + surge,
        spec: d.spec.template.spec,
      };
    }),
    ...of('StatefulSet').map((s) => ({
      name: s.metadata.name,
      pods: s.spec.replicas ?? 1,
      spec: s.spec.template.spec,
    })),
    ...of('CronJob').map((c) => ({
      name: c.metadata.name,
      pods: 1,
      spec: c.spec.jobTemplate.spec.template.spec,
    })),
    ...of('Job').map((j) => ({
      name: j.metadata.name,
      pods: 1,
      spec: j.spec.template.spec,
    })),
  ];

  // An image the cluster's policy does not know is refused there, at the first
  // nightly run of a job for example.
  for (const w of workloads) {
    for (const c of [...w.spec.containers, ...(w.spec.initContainers ?? [])]) {
      const image = c.image.replace(/[:@].*$/, '');
      if (!image.startsWith('ghcr.io/tropis/') && !TOOLS.includes(image)) {
        problems.push(
          `${env}: ${w.name} runs ${image}, which cluster/known-images.yaml does not allow`,
        );
      }
    }
  }

  // cert-manager proves each host name with a pod beside the Gateway, which the
  // cluster has to let run and Envoy has to reach.
  if (of('Gateway').some((g) => g.metadata.annotations?.[ISSUER])) {
    if (!TOOLS.includes(ACME_SOLVER.image)) {
      problems.push(
        `${env}: cluster/known-images.yaml does not allow ${ACME_SOLVER.image}, so no certificate is issued`,
      );
    }
    const admitted = of('NetworkPolicy').some(
      (p) =>
        p.spec.podSelector.matchLabels?.[ACME_SOLVER.label] === 'true' &&
        p.spec.ingress?.some((i) =>
          i.ports.some((port) => port.port === ACME_SOLVER.port),
        ),
    );
    if (!admitted) {
      problems.push(
        `${env}: no network policy lets the gateway reach cert-manager's solver, so no certificate is issued`,
      );
    }
  }

  // Init containers run one after the other before the rest, so a pod counts
  // for its largest one or for all its containers, whichever is more.
  const total = (kind, resource) =>
    workloads.reduce((sum, w) => {
      const of = (c) => quantity(c.resources?.[kind]?.[resource]);
      const running = w.spec.containers.reduce((s, c) => s + of(c), 0);
      const starting = (w.spec.initContainers ?? []).map(of);
      return sum + w.pods * Math.max(running, ...starting);
    }, 0);
  const needed = {
    pods: workloads.reduce((sum, w) => sum + w.pods, 0),
    'requests.cpu': total('requests', 'cpu'),
    'requests.memory': total('requests', 'memory'),
    'limits.memory': total('limits', 'memory'),
  };
  const hard = of('ResourceQuota')[0].spec.hard;
  for (const [key, value] of Object.entries(needed)) {
    const shown = key.endsWith('memory') ? mi(value) : value.toFixed(2);
    console.log(`${env}: ${key} at full scale ${shown}, quota ${hard[key]}`);
    if (value > quantity(hard[key])) {
      problems.push(`${env}: ${key} needs ${shown}, the quota is ${hard[key]}`);
    }
  }

  // Every backend pod may fill its pool. Past the database's limit new
  // connections are refused, which looks like an outage of the database.
  const backends = workloads.filter((w) => w.name.startsWith('backend-'));
  for (const [database, [key, fallback]] of Object.entries(POOLS)) {
    // A container's own value wins over the shared ConfigMap's.
    const pool = (w) =>
      Number(
        w.spec.containers
          .flatMap((c) => c.env ?? [])
          .find((e) => e.name === key)?.value ??
          config[key] ??
          fallback,
      );
    const connections = backends.reduce((sum, w) => sum + w.pods * pool(w), 0);
    const limit = DATABASE_CONNECTIONS[env][database];
    console.log(
      `${env}: ${database} ${connections} connections at full scale, limit ${limit}`,
    );
    if (connections > limit) {
      problems.push(
        `${env}: the backend pods may open ${connections} connections to ${database}, which accepts ${limit}`,
      );
    }
  }
}

const [prodFile, stagingFile, localFile] = process.argv.slice(2);
for (const [env, file] of [
  ['prod', prodFile],
  ['staging', stagingFile],
]) {
  check(env, JSON.parse(readFileSync(file, 'utf8')));
}

// The routes CI tests in a local cluster are the ones that ship.
routes.local = routesOf(JSON.parse(readFileSync(localFile, 'utf8')));
for (const [name, rules] of Object.entries(routes.local)) {
  for (const env of ['prod', 'staging']) {
    if (routes[env][name] !== rules) {
      problems.push(`HTTPRoute ${name} of local-kind is not the one of ${env}`);
    }
  }
}

// Production's data plane is its own. A name without a dot is a
// Service in the pod's own namespace, so it cannot be the other one's.
for (const [key, value] of Object.entries(configs.prod)) {
  const isEndpoint = /_(HOST|URL|ADDRESS|ENDPOINT)$/.test(key);
  const host = value.replace(/^\w+:\/\//, '').replace(/[:/].*$/, '');
  const shared = key === 'OTEL_EXPORTER_OTLP_ENDPOINT'; // one per cluster
  if (
    isEndpoint &&
    !shared &&
    host.includes('.') &&
    configs.staging[key] === value
  ) {
    problems.push(`prod and staging both use ${key}=${value}`);
  }
}
for (const key of [
  'KEYSPACE_ENV',
  'PULSAR_NAMESPACE',
  'TEMPORAL_NAMESPACE',
  'CORS_ORIGIN',
]) {
  if (configs.prod[key] === configs.staging[key]) {
    problems.push(`prod and staging have the same ${key}`);
  }
}

// The pool defaults above are the backend's.
const env = join(here, '../../apps/backend/src/config/env');
const schema = ['domain.env.ts', 'integration.env.ts']
  .map((f) => readFileSync(join(env, f), 'utf8'))
  .join('\n');
for (const [key, fallback] of Object.values(POOLS)) {
  if (!new RegExp(`${key}:[^;]*?\\.default\\(${fallback}\\)`).test(schema)) {
    problems.push(`${key} no longer defaults to ${fallback}: update POOLS`);
  }
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
