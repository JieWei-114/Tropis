/**
 * Validated environment config.
 *
 * Read once at module load, from /config.js in the image, whose container
 * writes it per environment, and from the Vite env vars of the build in the
 * native shells and `vite dev`. A missing value falls back to the local dev
 * stack, with a warning: that serves `vite dev` and the builds that only run
 * tests. A container does not start without its values
 * (docker/render-config.sh), nor does a shell build
 * (vite.config.ts).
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
  /** Turnstile site key (public) of the sign-up form; empty: no human check. */
  VITE_TURNSTILE_SITE_KEY: string;
  /** OAuth providers to offer; one the backend is not set up for is a dead end. */
  VITE_OAUTH_PROVIDERS: string[];
  /**
   * Where each tool of the System page opens, by its name in lower case.
   * Undefined when nobody said, which in `vite dev` means the ports of this
   * machine.
   */
  VITE_TOOL_URLS: Partial<Record<string, string>> | undefined;
  /** What was built, e.g. a commit: `service.version` of its telemetry. */
  VITE_RELEASE: string;
  /** Where a mobile build is updated (App Store, Play Store); may be empty. */
  VITE_STORE_URL: string;
}

const DEFAULTS = {
  VITE_RPC_URL: 'http://localhost:50051',
  VITE_ADMIN_RPC_URL: 'http://localhost:50071',
  VITE_WS_URL: 'http://localhost:3100',
  VITE_API_BASE_URL: 'http://localhost:3100',
  VITE_SITE_URL: 'http://localhost:5173',
  VITE_TENANT_ID: 'dev',
};

if (
  import.meta.env.VITE_RUNTIME_CONFIG === 'true' &&
  !window.__TROPIS_CONFIG__
) {
  // The request for it failed. Going on would call localhost instead.
  // The translations load after this file.
  document.body.textContent = navigator.language.startsWith('zh')
    ? 'Tropis 无法载入配置。请重新载入页面再试一次。'
    : 'Tropis could not load its configuration. Reload the page to try again.';
  throw new Error('/config.js did not load');
}

const raw = (key: string): string | undefined =>
  window.__TROPIS_CONFIG__?.[key] ??
  (import.meta.env[key] as string | undefined);

function readVar(key: keyof typeof DEFAULTS): string {
  const value = raw(key)?.trim();
  if (value) return value;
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

/** `a, b` as a list. */
const listOf = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

/** `grafana=https://…,jaeger=https://…` by name. */
function toolUrls(value: string | undefined): Env['VITE_TOOL_URLS'] {
  if (value === undefined) return import.meta.env.DEV ? undefined : {};
  return Object.fromEntries(
    listOf(value).map((item) => {
      const at = item.indexOf('=');
      return [item.slice(0, at), item.slice(at + 1)];
    }),
  );
}

export const env: Env = {
  VITE_RPC_URL: readVar('VITE_RPC_URL'),
  VITE_ADMIN_RPC_URL: readVar('VITE_ADMIN_RPC_URL'),
  VITE_WS_URL: readVar('VITE_WS_URL'),
  VITE_API_BASE_URL: readVar('VITE_API_BASE_URL'),
  VITE_SITE_URL: readVar('VITE_SITE_URL'),
  VITE_TENANT_ID: readVar('VITE_TENANT_ID'),
  VITE_OTLP_URL: optional(raw('VITE_OTLP_URL'), ''),
  VITE_TRACES_SAMPLE_RATIO: ratio(
    optional(raw('VITE_TRACES_SAMPLE_RATIO'), '1'),
  ),
  VITE_TURNSTILE_SITE_KEY: optional(raw('VITE_TURNSTILE_SITE_KEY'), ''),
  VITE_OAUTH_PROVIDERS: listOf(raw('VITE_OAUTH_PROVIDERS')),
  VITE_TOOL_URLS: toolUrls(raw('VITE_TOOL_URLS')),
  VITE_RELEASE: optional(import.meta.env.VITE_RELEASE, 'dev'),
  VITE_STORE_URL: optional(import.meta.env.VITE_STORE_URL, ''),
};
