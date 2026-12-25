/** What one worker process can be limited to (roles/worker/worker.module.ts). */
export const WORKER_PROFILES = [
  'relay',
  'events',
  'jobs',
  'workflows',
] as const;
export type WorkerProfile = (typeof WORKER_PROFILES)[number];

/**
 * Identity of this process, shared by the trace resource (tracing.ts) and
 * every log record, so logs and spans from one process are joinable on the
 * same `service.*` attributes.
 */
export interface ServiceInfo {
  name: string;
  version: string;
  environment: string;
  /**
   * Which role this process runs (all, public, admin, internal, realtime, worker, scheduler),
   * set by its entry point (src/roles/<role>/role.ts).
   */
  role: string;
  /** Set when a worker runs one profile only (WORKER_PROFILE). */
  profile?: WorkerProfile;
}

export function serviceInfo(env: NodeJS.ProcessEnv = process.env): ServiceInfo {
  const role = env.SERVICE_ROLE || 'all';
  return {
    name: env.OTEL_SERVICE_NAME || 'tropis-backend',
    version: env.SERVICE_VERSION || env.npm_package_version || '0.0.1',
    environment: env.NODE_ENV || 'development',
    role,
    // Read before validation; `all` and a value it will refuse mean no limit.
    profile:
      role === 'worker'
        ? WORKER_PROFILES.find((p) => p === env.WORKER_PROFILE)
        : undefined,
  };
}
