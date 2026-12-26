/**
 * OPS FEATURE — every tech grouped by what it IS (database, streaming,
 * observability, …), with its live status and a link to its console.
 */
import { useTranslation } from 'react-i18next';
import { Section } from '../../../components/Page';
import { env } from '../../../lib/env';
import { useFormat } from '../../../lib/format';
import type { ServiceState } from '../api/queries';

type Category =
  | 'services'
  | 'data'
  | 'streaming'
  | 'lake'
  | 'observability'
  | 'security'
  | 'delivery';

// Labels are translated (`ops.categories.*`, `ops.about.*`, and what each
// part is: `ops.kinds.<name>`); the names are proper nouns and stay.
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
  health?: string; // key in useStackHealth → live up/down
  url?: string; // console/UI on the machine of a developer
}

const TECHS: Tech[] = [
  {
    name: 'Backend',
    category: 'services',
    url: 'http://localhost:3100/api/docs',
    health: 'backend',
  },
  { name: 'Keys', category: 'services' },
  {
    name: 'PostgreSQL',
    category: 'data',
    health: 'postgres',
    url: 'http://localhost:5050',
  },
  {
    name: 'MongoDB',
    category: 'data',
    health: 'mongo',
    url: 'http://localhost:8085',
  },
  {
    name: 'ClickHouse',
    category: 'data',
    health: 'clickhouse',
    url: 'http://localhost:8124',
  },
  {
    name: 'Redis',
    category: 'data',
    health: 'redis',
    url: 'http://localhost:5540',
  },
  {
    name: 'Aerospike',
    category: 'data',
    health: 'aerospike',
  },
  {
    name: 'Elasticsearch',
    category: 'data',
    health: 'elasticsearch',
    url: 'http://localhost:5601',
  },
  {
    name: 'pgvector',
    category: 'data',
    health: 'pgvector',
  },
  {
    name: 'SeaweedFS',
    category: 'data',
    health: 'seaweedfs',
    url: 'http://localhost:9902',
  },
  {
    name: 'Pulsar',
    category: 'streaming',
    health: 'pulsar',
    url: 'http://localhost:9527',
  },
  {
    name: 'Flink',
    category: 'streaming',
    url: 'http://localhost:8081',
  },
  {
    name: 'Temporal',
    category: 'streaming',
    health: 'temporal',
    url: 'http://localhost:8233',
  },
  {
    name: 'Superset',
    category: 'lake',
    url: 'http://localhost:3200',
  },
  {
    name: 'Trino',
    category: 'lake',
    url: 'http://localhost:8090',
  },
  {
    name: 'Apache Iceberg',
    category: 'lake',
  },
  {
    name: 'Airflow',
    category: 'lake',
    url: 'http://localhost:8088',
  },
  {
    name: 'Marquez',
    category: 'lake',
    url: 'http://localhost:3300',
  },
  {
    name: 'Debezium',
    category: 'lake',
  },
  {
    name: 'Prometheus',
    category: 'observability',
    url: 'http://localhost:9090',
  },
  {
    name: 'Grafana',
    category: 'observability',
    url: 'http://localhost:3101',
  },
  {
    name: 'Jaeger',
    category: 'observability',
    url: 'http://localhost:16686',
  },
  {
    name: 'OpenTelemetry Collector',
    category: 'observability',
  },
  {
    name: 'Alertmanager',
    category: 'observability',
    url: 'http://localhost:9093',
  },
  {
    name: 'Vault',
    category: 'security',
    url: 'http://localhost:8200',
  },
  {
    name: 'OPA',
    category: 'security',
    health: 'opa',
  },
  { name: 'Argo CD', category: 'delivery' },
  {
    name: 'Mailpit',
    category: 'delivery',
    url: 'http://localhost:8025',
  },
  {
    name: 'grpcui',
    category: 'delivery',
    url: 'http://localhost:8084',
  },
  {
    name: 'Dozzle',
    category: 'delivery',
    url: 'http://localhost:9999',
  },
];

/**
 * Where it opens: as configured (VITE_TOOL_URLS), by its name in lower case
 * without spaces. In production a tool that is not named has no link: a port
 * on the reader's own machine is no place to send them.
 */
const urlOf = ({ name, url }: Tech): string | undefined =>
  env.VITE_TOOL_URLS
    ? env.VITE_TOOL_URLS[name.toLowerCase().replaceAll(' ', '')]
    : url;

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
  unused: 'border border-edge',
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
  const url = urlOf(tech);
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_8.5rem_6rem] items-center gap-4 px-5 py-3 max-md:grid-cols-[minmax(0,1fr)_auto] max-md:gap-x-3 max-md:gap-y-1 max-md:px-4">
      <div className="min-w-0">
        <p className="text-sm font-medium text-heading">{tech.name}</p>
        <p className="text-xs text-muted">
          {t(`ops.kinds.${tech.name}`)}
          {note && ` · ${note}`}
        </p>
      </div>
      <span
        className={`inline-flex items-center gap-2 text-xs ${status === 'down' ? 'font-medium text-danger' : 'text-body'}`}
      >
        <span className={`size-2 shrink-0 rounded-full ${DOTS[status]}`} />
        {t(`ops.status.${status}`)}
      </span>
      {url && (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          title={url}
          aria-label={t('ops.openNamed', { name: tech.name })}
          className="inline-flex min-h-6 items-center text-xs font-medium text-primary-soft underline-offset-2 hover:underline max-md:col-span-full"
        >
          {t('ops.open')} ↗
        </a>
      )}
    </li>
  );
}

/** The answer someone opens the page for, before the list that proves it. */
function Summary({ services }: { services: ServiceState[] }) {
  const { t } = useTranslation();
  const format = useFormat();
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
            ? t('ops.summary.down', { count: down.length })
            : t('ops.summary.allUp')}
        </p>
        <p className="mt-0.5 text-ui text-muted">
          {down.length > 0 &&
            t('ops.summary.who', { names: format.list(down) })}
          {t('ops.summary.count', { up, total: known })}
        </p>
      </div>
    </div>
  );
}

export function SystemMap({
  services,
  forbidden,
  notes,
}: {
  services: ServiceState[];
  /** Nobody said how they are: no summary of that either. */
  forbidden: boolean;
  notes?: Record<string, string>;
}) {
  const { t } = useTranslation();
  return (
    <>
      {!forbidden && <Summary services={services} />}
      {CATEGORIES.map((key) => (
        <Section
          key={key}
          layout="side"
          title={t(`ops.categories.${key}`)}
          intro={t(`ops.about.${key}`)}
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
