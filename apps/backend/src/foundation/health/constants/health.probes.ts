import type { Role } from '../../../config/env.validation';
import type {
  ServiceInfo,
  WorkerProfile,
} from '../../../kernel/observability/service-info';

/**
 * One probe per capability, named after the capability, never the
 * technology: the adapter in use is reported next to the status. A
 * capability a role does not load is not probed.
 */
export const PROBE_KEYS = [
  'documents',
  'relational',
  'vector',
  'search',
  'olap',
  'warehouse',
  'objects',
  'graph',
  'cache',
  'kv',
  'lock',
  'ratelimit',
  'dedup',
  'messaging',
  'consumers',
  'jobs',
  'workflow',
  'realtime',
  'secrets',
  'policy',
  'mail',
  'keys',
] as const;

export type ProbeKey = (typeof PROBE_KEYS)[number];

export type ServiceRole = 'all' | Role;

/**
 * What each role cannot serve without: /readyz on the ops port is 503 while
 * any of these is down. Every other probe is optional: a failure is reported
 * as degraded in /readyz but keeps the role in rotation, so
 * an outage of a store only some requests touch does not take the role out.
 * Cache and ratelimit are never required: both degrade on their own (a cache
 * miss loads from the source, the rate limiter lets calls through), so a
 * Redis blip must not take every pod out of rotation. A required capability
 * the role does not load fails its boot (HealthProbesService).
 */
export const READINESS_PROBES: Readonly<
  Record<ServiceRole, readonly ProbeKey[]>
> = {
  all: [
    'documents',
    'kv',
    'lock',
    'dedup',
    'policy',
    'messaging',
    'consumers',
    'jobs',
  ],
  public: ['documents', 'kv', 'policy', 'messaging'],
  admin: ['documents', 'kv', 'policy'],
  internal: ['documents', 'kv'],
  realtime: ['documents', 'kv', 'policy'],
  worker: ['documents', 'lock', 'dedup', 'messaging', 'consumers', 'jobs'],
  scheduler: ['jobs'],
};

/** The same for a worker that runs one profile (WORKER_PROFILE). */
export const PROFILE_READINESS_PROBES: Readonly<
  Record<WorkerProfile, readonly ProbeKey[]>
> = {
  relay: ['documents', 'messaging'],
  events: ['documents', 'dedup', 'messaging', 'consumers'],
  jobs: ['documents', 'lock', 'jobs'],
  workflows: ['documents', 'workflow'],
};

/**
 * Optional probes that cost no network round trip, so /readyz runs them
 * next to the required ones; every other optional probe runs only for the
 * full report (OpsAdminService/GetStack).
 */
export const CHEAP_PROBES: readonly ProbeKey[] = ['consumers'];

/** Which probes a report runs: the role's readiness set, or every probe. */
export type ProbeScope = 'readiness' | 'full';

/** How long one probe run is reused, so polling cannot multiply probe load. */
export const PROBE_CACHE_MS = 3_000;

/** A probe that has not answered by then counts as down. */
export const PROBE_TIMEOUT_MS = 3_000;

/** The required probes of what this process runs. */
export function requiredProbes({
  role,
  profile,
}: Pick<ServiceInfo, 'role' | 'profile'>): readonly ProbeKey[] {
  if (profile) return PROFILE_READINESS_PROBES[profile];
  return READINESS_PROBES[role as ServiceRole] ?? READINESS_PROBES.all;
}
