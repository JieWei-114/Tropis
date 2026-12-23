/**
 * Validated environment config.
 *
 * Reads Vite env vars once at module load. A missing value falls back to the
 * local dev stack, with a warning: that serves `vite dev` and the builds that
 * only run tests. An image never gets here without its values, since the
 * Dockerfile refuses to build without them.
 */

interface Env {
  /** Backend RPC endpoint (Connect protocol, public listener). */
  VITE_RPC_URL: string;
  /** Admin RPC endpoint (users, onboarding, the stack). */
  VITE_ADMIN_RPC_URL: string;
  /** Socket.io gateway URL. */
  VITE_WS_URL: string;
  /** REST API base URL. */
  VITE_API_BASE_URL: string;
  /** Public site origin, used to build absolute canonical/OG URLs for SEO. */
  VITE_SITE_URL: string;
  /** Tenant this console signs in to, sent as X-Tenant-ID. */
  VITE_TENANT_ID: string;
  /** OTLP/HTTP endpoint for browser telemetry; empty turns it off. */
  VITE_OTLP_URL: string;
  /** Share of traces kept (0–1); the same as the backend's. */
  VITE_TRACES_SAMPLE_RATIO: number;
  /** What was built, e.g. a commit: `service.version` of its telemetry. */
  VITE_RELEASE: string;
}

const DEFAULTS = {
  VITE_RPC_URL: 'http://localhost:50051',
  VITE_ADMIN_RPC_URL: 'http://localhost:50071',
  VITE_WS_URL: 'http://localhost:3100',
  VITE_API_BASE_URL: 'http://localhost:3100',
  VITE_SITE_URL: 'http://localhost:5173',
  VITE_TENANT_ID: 'dev',
};

function readVar(key: keyof typeof DEFAULTS): string {
  const raw = import.meta.env[key];
  if (typeof raw === 'string' && raw.trim() !== '') return raw.trim();
  console.warn(
    `[env] ${key} is not set — falling back to default "${DEFAULTS[key]}"`,
  );
  return DEFAULTS[key];
}

/** A value that may be left out. */
const optional = (value: string | undefined, fallback: string): string =>
  value?.trim() || fallback;

function ratio(value: string): number {
  const n = Number(value);
  if (n >= 0 && n <= 1) return n;
  console.warn(`[env] VITE_TRACES_SAMPLE_RATIO must be 0 to 1, not ${value}`);
  return 0;
}

export const env: Env = {
  VITE_RPC_URL: readVar('VITE_RPC_URL'),
  VITE_ADMIN_RPC_URL: readVar('VITE_ADMIN_RPC_URL'),
  VITE_WS_URL: readVar('VITE_WS_URL'),
  VITE_API_BASE_URL: readVar('VITE_API_BASE_URL'),
  VITE_SITE_URL: readVar('VITE_SITE_URL'),
  VITE_TENANT_ID: readVar('VITE_TENANT_ID'),
  VITE_OTLP_URL: optional(import.meta.env.VITE_OTLP_URL, ''),
  VITE_TRACES_SAMPLE_RATIO: ratio(
    optional(import.meta.env.VITE_TRACES_SAMPLE_RATIO, '1'),
  ),
  VITE_RELEASE: optional(import.meta.env.VITE_RELEASE, 'dev'),
};
