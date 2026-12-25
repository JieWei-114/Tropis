// Checks what no single manifest shows, on the rendered prod overlays of the
// data platform and of the application:
//
//   kubectl kustomize data/k8s/overlays/prod  | yq ea -o=json '[.]' > data-prod.json
//   kubectl kustomize infra/k8s/overlays/prod | yq ea -o=json '[.]' > prod.json
//   node data/k8s/check-prod.mjs data-prod.json prod.json
import { readFileSync } from 'node:fs';

const [platform, application] = process.argv
  .slice(2)
  .map((file) => JSON.parse(readFileSync(file, 'utf8')));

const problems = [];
const wave = (o) =>
  Number(o.metadata.annotations?.['argocd.argoproj.io/sync-wave'] ?? 0);

// Argo CD waits for a wave before it applies the next, so a pod whose settings
// come with its own wave or a later one may wait for ever. A local cluster does
// not show it: `kubectl apply` knows no waves.
const nameOf = (o) =>
  ({
    ExternalSecret: `Secret/${o.spec?.target?.name}`,
    Certificate: `Secret/${o.spec?.secretName}`,
  })[o.kind] ?? `${o.kind}/${o.metadata.name}`;
const made = new Map(platform.map((o) => [nameOf(o), wave(o)]));
const podOf = (o) => o.spec?.podTemplate?.spec ?? o.spec?.template?.spec;
function needsOf(o) {
  const pod = podOf(o);
  const containers = [...pod.containers, ...(pod.initContainers ?? [])];
  const from = containers.flatMap((c) => [
    ...(c.envFrom ?? []).map((e) => [e.configMapRef, e.secretRef]),
    ...(c.env ?? []).map((e) => [
      e.valueFrom?.configMapKeyRef,
      e.valueFrom?.secretKeyRef,
    ]),
  ]);
  const account = o.spec.serviceAccount ?? pod.serviceAccountName;
  return new Set([
    `Namespace/${o.metadata.namespace}`,
    ...(account ? [`ServiceAccount/${account}`] : []),
    ...from.flatMap(([config, secret]) => [
      ...(config ? [`ConfigMap/${config.name}`] : []),
      ...(secret ? [`Secret/${secret.name}`] : []),
    ]),
    ...(pod.volumes ?? []).flatMap((v) => [
      ...(v.configMap ? [`ConfigMap/${v.configMap.name}`] : []),
      ...(v.secret ? [`Secret/${v.secret.secretName}`] : []),
    ]),
  ]);
}
const workloads = platform.filter(podOf);
for (const o of workloads) {
  for (const need of needsOf(o)) {
    if (!made.has(need)) {
      problems.push(`${o.metadata.name} needs ${need}, which nothing makes`);
    } else if (made.get(need) >= wave(o)) {
      problems.push(
        `${o.metadata.name} (wave ${wave(o)}) needs ${need}, which comes in wave ${made.get(need)}`,
      );
    }
  }
}

// A wave of jobs that cannot run before the tables exist holds up the tables.
const tables = wave(workloads.find((o) => o.metadata.name === 'lake-tables'));
for (const o of workloads.filter((o) => o.kind === 'FlinkDeployment')) {
  if (wave(o) <= tables) {
    problems.push(
      `${o.metadata.name} starts before lake-tables made its table`,
    );
  }
}

// The lake reads tracking events where the backend publishes them.
const setting = (objects, name) =>
  objects.find(
    (o) => o.kind === 'ConfigMap' && o.metadata.name.startsWith(name),
  ).data.PULSAR_NAMESPACE;
const reads = setting(platform, 'data-config');
const writes = setting(application, 'backend-config');
if (reads !== writes) {
  problems.push(`the lake reads Pulsar's ${reads}, the backend uses ${writes}`);
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`${workloads.length} workloads start in an order that can work`);
