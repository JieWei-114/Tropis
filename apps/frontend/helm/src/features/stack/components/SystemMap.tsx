/**
 * STACK FEATURE — every tech grouped by what it IS (database, streaming,
 * observability, …), with its live status and a link to its console.
 */
import { useTranslation } from 'react-i18next';
import { Section } from '../../../components/Page';
import type { ServiceState } from '../api/queries';

type Category =
  | 'services'
  | 'data'
  | 'streaming'
  | 'lake'
  | 'observability'
  | 'security'
  | 'delivery';

// Labels are translated (`stack.categories.*`, `stack.about.*`); the names and
// `kind` strings below stay as they are: proper nouns and what they go by.
const CATEGORIES: Category[] = [
  'services',
  'data',
  'streaming',
  'lake',
  'observability',
  'security',
  'delivery',
];

interface Tech {
  name: string;
  category: Category;
  kind: string; // what the tech IS
  health?: string; // key in useStackHealth → live up/down
  url?: string; // console/UI
}

const TECHS: Tech[] = [
  {
    name: 'Backend',
    category: 'services',
    kind: 'NestJS · RPC (Connect, gRPC, gRPC-Web) + REST',
    url: 'http://localhost:3100/api/docs',
    health: 'backend',
  },
  { name: 'Keys', category: 'services', kind: 'Rust gRPC service (:50052)' },
  {
    name: 'PostgreSQL',
    category: 'data',
    kind: 'relational database',
    health: 'postgres',
    url: 'http://localhost:5050',
  },
  {
    name: 'MongoDB',
    category: 'data',
    kind: 'document database',
    health: 'mongo',
    url: 'http://localhost:8085',
  },
  {
    name: 'ClickHouse',
    category: 'data',
    kind: 'columnar OLAP database',
    health: 'clickhouse',
    url: 'http://localhost:8124',
  },
  {
    name: 'Redis',
    category: 'data',
    kind: 'in-memory key-value store',
    health: 'redis',
    url: 'http://localhost:5540',
  },
  {
    name: 'Aerospike',
    category: 'data',
    kind: 'key-value store',
    health: 'aerospike',
  },
  {
    name: 'Elasticsearch',
    category: 'data',
    kind: 'search engine',
    health: 'elasticsearch',
    url: 'http://localhost:5601',
  },
  {
    name: 'pgvector',
    category: 'data',
    kind: 'vector search (Postgres extension)',
    health: 'pgvector',
  },
  {
    name: 'SeaweedFS',
    category: 'data',
    kind: 'S3 object storage',
    health: 'seaweedfs',
    url: 'http://localhost:9902',
  },
  {
    name: 'Pulsar',
    category: 'streaming',
    kind: 'message broker',
    health: 'pulsar',
    url: 'http://localhost:9527',
  },
  {
    name: 'Flink',
    category: 'streaming',
    kind: 'stream processing',
    url: 'http://localhost:8081',
  },
  {
    name: 'Temporal',
    category: 'streaming',
    kind: 'workflow engine',
    health: 'temporal',
    url: 'http://localhost:8233',
  },
  {
    name: 'Superset',
    category: 'lake',
    kind: 'business dashboards',
    url: 'http://localhost:3200',
  },
  {
    name: 'Trino',
    category: 'lake',
    kind: 'SQL over the lake',
    url: 'http://localhost:8090',
  },
  {
    name: 'Apache Iceberg',
    category: 'lake',
    kind: 'table format, catalogued by Polaris',
  },
  {
    name: 'Airflow',
    category: 'lake',
    kind: 'scheduled runs of dbt and Spark',
    url: 'http://localhost:8088',
  },
  {
    name: 'Marquez',
    category: 'lake',
    kind: 'data lineage',
    url: 'http://localhost:3300',
  },
  {
    name: 'Debezium',
    category: 'lake',
    kind: 'change capture from MongoDB, through Kafka',
  },
  {
    name: 'Prometheus',
    category: 'observability',
    kind: 'metrics database',
    url: 'http://localhost:9090',
  },
  {
    name: 'Grafana',
    category: 'observability',
    kind: 'metrics dashboards',
    url: 'http://localhost:3101',
  },
  {
    name: 'Jaeger',
    category: 'observability',
    kind: 'distributed tracing',
    url: 'http://localhost:16686',
  },
  {
    name: 'OpenTelemetry Collector',
    category: 'observability',
    kind: 'telemetry pipeline',
  },
  {
    name: 'Alertmanager',
    category: 'observability',
    kind: 'alerting',
    url: 'http://localhost:9093',
  },
  {
    name: 'Vault',
    category: 'security',
    kind: 'secrets manager',
    url: 'http://localhost:8200',
  },
  {
    name: 'OPA',
    category: 'security',
    kind: 'policy engine (Wasm, in the backend)',
    health: 'opa',
  },
  { name: 'Argo CD', category: 'delivery', kind: 'GitOps continuous delivery' },
  {
    name: 'Mailpit',
    category: 'delivery',
    kind: 'email testing',
    url: 'http://localhost:8025',
  },
  {
    name: 'grpcui',
    category: 'delivery',
    kind: 'gRPC test console',
    url: 'http://localhost:8083',
  },
  {
    name: 'Dozzle',
    category: 'delivery',
    kind: 'container logs',
    url: 'http://localhost:9999',
  },
];

function statusOf(
  t: Tech,
  services: ServiceState[],
): ServiceState['status'] | null {
  if (!t.health) return null;
  const status = services.find((s) => s.name === t.health)?.status;
  return !status || status === 'unknown' ? null : status;
}

const DOTS: Record<string, string> = {
  up: 'bg-success',
  down: 'bg-danger',
  // The backend did not answer, so the real state is not known: a warning,
  // never a confirmed failure.
  unreachable: 'bg-warning',
  loading: 'animate-pulse bg-faint',
  unchecked: 'border border-edge',
};

function Row({
  tech,
  services,
  note,
}: {
  tech: Tech;
  services: ServiceState[];
  note?: string;
}) {
  const { t } = useTranslation();
  const status = statusOf(tech, services) ?? 'unchecked';
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_8.5rem_6rem] items-center gap-4 px-5 py-3 max-md:grid-cols-[minmax(0,1fr)_auto] max-md:gap-x-3 max-md:gap-y-1 max-md:px-4">
      <div className="min-w-0">
        <p className="text-sm font-medium text-heading">{tech.name}</p>
        <p className="text-xs text-muted">
          {tech.kind}
          {note && ` · ${note}`}
        </p>
      </div>
      <span
        className={`inline-flex items-center gap-2 text-xs ${status === 'down' ? 'font-medium text-danger' : 'text-body'}`}
      >
        <span className={`size-2 shrink-0 rounded-full ${DOTS[status]}`} />
        {t(`stack.status.${status}`)}
      </span>
      {tech.url && (
        <a
          href={tech.url}
          target="_blank"
          rel="noopener noreferrer"
          title={tech.url}
          aria-label={t('stack.openNamed', { name: tech.name })}
          className="text-xs font-medium text-primary-soft underline-offset-2 hover:underline max-md:col-span-full"
        >
          {t('stack.open')} ↗
        </a>
      )}
    </li>
  );
}

/** The answer someone opens the page for, before the list that proves it. */
function Summary({ services }: { services: ServiceState[] }) {
  const { t } = useTranslation();
  const checked = TECHS.filter((tech) => tech.health).map((tech) => ({
    name: tech.name,
    status: statusOf(tech, services),
  }));
  const named = (status: string) =>
    checked.filter((c) => c.status === status).map((c) => c.name);
  const up = named('up').length;
  const down = named('down');
  const known = up + down.length;
  if (known === 0) return null;
  return (
    <div
      role="status"
      className={`flex items-start gap-3 rounded-xl border px-5 py-4 ${
        down.length > 0
          ? 'border-danger/40 bg-card'
          : 'border-success/40 bg-card'
      }`}
    >
      <span
        className={`mt-1.5 size-2.5 shrink-0 rounded-full ${down.length > 0 ? 'bg-danger' : 'bg-success'}`}
      />
      <div>
        <p className="font-semibold text-heading">
          {down.length > 0
            ? t('stack.summary.down', { count: down.length })
            : t('stack.summary.allUp')}
        </p>
        <p className="mt-0.5 text-ui text-muted">
          {down.length > 0 && `${down.join(', ')}. `}
          {t('stack.summary.count', { up, total: known })}
        </p>
      </div>
    </div>
  );
}

export function SystemMap({
  services,
  notes,
}: {
  services: ServiceState[];
  notes?: Record<string, string>;
}) {
  const { t } = useTranslation();
  return (
    <>
      <Summary services={services} />
      {CATEGORIES.map((key) => (
        <Section
          key={key}
          layout="side"
          title={t(`stack.categories.${key}`)}
          intro={t(`stack.about.${key}`)}
        >
          <ul className="divide-y divide-border-soft overflow-hidden rounded-xl border border-border bg-card">
            {TECHS.filter((tech) => tech.category === key).map((tech) => (
              <Row
                key={tech.name}
                tech={tech}
                services={services}
                note={notes?.[tech.name]}
              />
            ))}
          </ul>
        </Section>
      ))}
    </>
  );
}
