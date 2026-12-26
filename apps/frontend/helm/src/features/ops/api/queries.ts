/**
 * OPS FEATURE — polls what the backend runs on (OpsAdminService.GetStack,
 * admins only) every 10s and exposes per-service state for the health cards.
 *
 * On a query, so the poll pauses while the tab is hidden (TanStack's
 * refetchInterval does not run in the background), overlapping probes are
 * deduplicated, and leaving the page cancels the request in flight.
 */
import { queryOptions, useQuery } from '@tanstack/react-query';
import { getStack, type Stack, type StackCapability } from '../../../lib/api';
import { parseApiError } from '../../../lib/error';
import { opsKeys } from './keys';

export interface ServiceState {
  name: string;
  /**
   * 'unreachable' means WE could not reach the backend — distinct from 'down',
   * which is the backend telling us a dependency is failing. The two must stay
   * separate, or a dropped connection on this end reads as a cluster-wide
   * outage. 'unknown' means nobody said: the caller may not ask, or the role
   * that answered does not load that capability. 'unused' means this
   * deployment does without it: another adapter is selected, or none.
   */
  status: 'up' | 'down' | 'unused' | 'loading' | 'unreachable' | 'unknown';
}

/**
 * `backend` is not a capability the server lists — it is derived: if the probe
 * answered at all, the backend is up, and if it did not, it is unreachable.
 * Deriving it is what lets the Stack page report a status for the service that
 * serves the page itself.
 */
const DERIVED_BACKEND = 'backend';

/**
 * The server names capabilities, not technologies: each technology
 * on the page reads the capability it backs, and is unused when another
 * adapter is selected (a broker swapped for Kafka leaves Pulsar unused).
 */
const SERVICE_PROBES: Record<string, { probe: string; adapter?: string }> = {
  mongo: { probe: 'documents' },
  redis: { probe: 'cache', adapter: 'redis' },
  postgres: { probe: 'relational' },
  elasticsearch: { probe: 'search', adapter: 'elasticsearch' },
  clickhouse: { probe: 'olap', adapter: 'clickhouse' },
  pulsar: { probe: 'messaging', adapter: 'pulsar' },
  seaweedfs: { probe: 'objects', adapter: 's3' },
  opa: { probe: 'policy' },
  temporal: { probe: 'workflow', adapter: 'temporal' },
  aerospike: { probe: 'kv', adapter: 'aerospike' },
  pgvector: { probe: 'vector', adapter: 'pgvector' },
};

const SERVICE_ORDER = [DERIVED_BACKEND, ...Object.keys(SERVICE_PROBES)];

const POLL_MS = 10_000;

/** Each card's state from one answer. */
function servicesFrom(stack: Stack): ServiceState[] {
  const byName = new Map(stack.capabilities.map((c) => [c.name, c]));
  return SERVICE_ORDER.map((name) => {
    if (name === DERIVED_BACKEND) return { name, status: 'up' as const };
    const { probe, adapter } = SERVICE_PROBES[name];
    const capability = byName.get(probe);
    if (!capability) return { name, status: 'unknown' as const };
    if (
      capability.status === 'disabled' ||
      (adapter !== undefined && capability.adapter !== adapter)
    ) {
      return { name, status: 'unused' as const };
    }
    const up = capability.status === 'up';
    return { name, status: up ? ('up' as const) : ('down' as const) };
  });
}

/**
 * Each card's state when there was no answer. A refusal still proves the
 * backend is up; anything else says nothing about its dependencies.
 */
function servicesWithout(forbidden: boolean): ServiceState[] {
  return SERVICE_ORDER.map((name) => ({
    name,
    status: !forbidden
      ? ('unreachable' as const)
      : name === DERIVED_BACKEND
        ? ('up' as const)
        : ('unknown' as const),
  }));
}

export const stackQuery = queryOptions({
  queryKey: opsKeys.stack(),
  queryFn: ({ signal }) => getStack({ signal }),
  // The next poll is the retry: retrying first would only delay showing
  // that the backend is unreachable.
  retry: false,
});

/**
 * Whether one of these capabilities is switched off here (its adapter is
 * `disabled`); undefined until the server answered. One it does not list, or
 * may not tell this user about, does not count as off.
 */
export function useSwitchedOff(...names: string[]): boolean | undefined {
  const { data, isPending } = useQuery(stackQuery);
  if (isPending) return undefined;
  return !!data?.capabilities.some(
    (c) => names.includes(c.name) && c.status === 'disabled',
  );
}

/**
 * What this server says of one capability: null when it does not list it or
 * would not say, undefined until it answered.
 */
export function useCapability(
  name: string,
): StackCapability | null | undefined {
  const { data, isPending } = useQuery(stackQuery);
  if (isPending) return undefined;
  return data?.capabilities.find((c) => c.name === name) ?? null;
}

export function useStackHealth() {
  const query = useQuery({
    ...stackQuery,
    // A refusal is the answer for as long as this user is signed in.
    refetchInterval: (q) =>
      q.state.error && parseApiError(q.state.error).isAuth ? false : POLL_MS,
  });

  const forbidden = query.isError && parseApiError(query.error).isAuth;
  const services: ServiceState[] = query.isError
    ? servicesWithout(forbidden)
    : query.data
      ? servicesFrom(query.data)
      : SERVICE_ORDER.map((name) => ({ name, status: 'loading' as const }));

  return {
    services,
    /** The signed-in user is not an admin, so the server would not say. */
    forbidden,
    lastChecked: query.dataUpdatedAt ? new Date(query.dataUpdatedAt) : null,
    checkHealth: () => query.refetch(),
  };
}
