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
}

const DEFAULTS: Env = {
  VITE_RPC_URL: 'http://localhost:50051',
  VITE_ADMIN_RPC_URL: 'http://localhost:50071',
  VITE_WS_URL: 'http://localhost:3100',
  VITE_API_BASE_URL: 'http://localhost:3100',
  VITE_SITE_URL: 'http://localhost:5173',
  VITE_TENANT_ID: 'dev',
};

function readVar(key: keyof Env): string {
  const raw = import.meta.env[key];
  if (typeof raw === 'string' && raw.trim() !== '') return raw.trim();
  console.warn(
    `[env] ${key} is not set — falling back to default "${DEFAULTS[key]}"`,
  );
  return DEFAULTS[key];
}

export const env: Env = {
  VITE_RPC_URL: readVar('VITE_RPC_URL'),
  VITE_ADMIN_RPC_URL: readVar('VITE_ADMIN_RPC_URL'),
  VITE_WS_URL: readVar('VITE_WS_URL'),
  VITE_API_BASE_URL: readVar('VITE_API_BASE_URL'),
  VITE_SITE_URL: readVar('VITE_SITE_URL'),
  VITE_TENANT_ID: readVar('VITE_TENANT_ID'),
};
