/**
 * STACK FEATURE — polls the backend /api/health endpoint (through the SDK)
 * every 10s and exposes per-service up/down state for the health cards.
 *
 * On a query, so the poll pauses while the tab is hidden (TanStack's
 * refetchInterval does not run in the background), overlapping probes are
 * deduplicated, and leaving the page cancels the request in flight.
 */
import { useQuery } from '@tanstack/react-query';
import {
  getHealth,
  type HealthCheck,
  type HealthStatus,
} from '../../../lib/api';

export interface ServiceState {
  name: string;
  /**
   * 'unreachable' means WE could not reach the backend — distinct from 'down',
   * which is the backend telling us a dependency is failing. The two must stay
   * separate, or a dropped connection on this end reads as a cluster-wide
   * outage.
   */
  status: 'up' | 'down' | 'loading' | 'unreachable';
}

/**
 * `backend` is not a key in the health payload — it is derived: if the probe
 * answered at all, the backend is up, and if it did not, it is unreachable.
 * Deriving it is what lets the Stack page report a status for the service that
 * serves the page itself.
 */
const DERIVED_BACKEND = 'backend';

/**
 * The health payload names capabilities, not technologies: each technology
 * on the page reads the capability it backs, and must be that capability's
 * selected adapter (a broker swapped for Kafka leaves the Pulsar card down).
 * A failing server answers a problem whose `checks[]` names no adapters;
 * there a capability that is up counts as up whatever backs it.
 */
const SERVICE_PROBES: Record<string, { probe: string; adapter?: string }> = {
  mongo: { probe: 'documents' },
  redis: { probe: 'cache', adapter: 'redis' },
  postgres: { probe: 'relational' },
  elasticsearch: { probe: 'search', adapter: 'elasticsearch' },
  clickhouse: { probe: 'olap', adapter: 'clickhouse' },
  pulsar: { probe: 'messaging', adapter: 'pulsar' },
  minio: { probe: 'objects', adapter: 'minio' },
  opa: { probe: 'policy' },
  temporal: { probe: 'workflow', adapter: 'temporal' },
  aerospike: { probe: 'kv', adapter: 'aerospike' },
  pgvector: { probe: 'vector', adapter: 'pgvector' },
};

const SERVICE_ORDER = [DERIVED_BACKEND, ...Object.keys(SERVICE_PROBES)];

const POLL_MS = 10_000;

/** Each card's state from one health answer. */
function servicesFrom(health: HealthStatus): ServiceState[] {
  const byName = new Map<string, HealthCheck>(
    health.checks.map((c) => [c.name, c]),
  );
  return SERVICE_ORDER.map((name) => {
    if (name === DERIVED_BACKEND) return { name, status: 'up' as const };
    const { probe, adapter } = SERVICE_PROBES[name];
    const check = byName.get(probe);
    const up =
      check?.status === 'up' &&
      !check.disabled &&
      (adapter === undefined ||
        check.adapter === undefined ||
        check.adapter === adapter);
    return { name, status: up ? ('up' as const) : ('down' as const) };
  });
}

export function useStackHealth() {
  const query = useQuery({
    queryKey: ['stack', 'health'],
    queryFn: ({ signal }) => getHealth({ signal }),
    refetchInterval: POLL_MS,
    // The next poll is the retry: retrying first would only delay showing
    // that the backend is unreachable.
    retry: false,
  });

  const services: ServiceState[] = query.isError
    ? // Could not reach the backend at all — do not claim every dependency is down.
      SERVICE_ORDER.map((name) => ({ name, status: 'unreachable' as const }))
    : query.data
      ? servicesFrom(query.data)
      : SERVICE_ORDER.map((name) => ({ name, status: 'loading' as const }));

  return {
    services,
    lastChecked: query.dataUpdatedAt ? new Date(query.dataUpdatedAt) : null,
    checking: query.isFetching,
    checkHealth: () => query.refetch(),
  };
}
