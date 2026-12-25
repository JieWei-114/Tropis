/**
 * What the site knows about its environment. Read when a page is rendered, not
 * when the site is built (`NEXT_PUBLIC_*` would be), so one image runs
 * everywhere. Pages that are kept are rendered on their first visit for the
 * same reason (app/[locale]/layout.tsx).
 */
export const SITE_NAME = 'Tropis';
export const SOURCE_URL = 'https://github.com/JieWei-114/Tropis';

/** While the image is built there is no environment yet, and nothing rendered
 *  then is served (app/[locale]/layout.tsx). */
export const isBuilding = () =>
  process.env.NEXT_PHASE === 'phase-production-build';

// `example.com:443` parses as well, with `example.com:` for its scheme.
const isWebUrl = (value: string) =>
  /^https?:\/\//.test(value) && URL.canParse(value);

/** An empty value counts as unset; only `next dev` and tests have a default. */
function urlOf(name: 'SITE_URL' | 'CONSOLE_URL', local: string): string {
  const value = process.env[name]?.trim().replace(/\/$/, '') ?? '';
  if (isWebUrl(value)) return value;
  if (value || (process.env.NODE_ENV === 'production' && !isBuilding())) {
    throw new Error(`${name} must be an absolute URL, not "${value}"`);
  }
  return local;
}

/** This site's own origin: canonical, Open Graph and sitemap URLs. */
export const siteUrl = () => urlOf('SITE_URL', 'http://localhost:4000');
/** Where the "Open the console" link points: helm, as `make dev` serves it. */
export const consoleUrl = () => urlOf('CONSOLE_URL', 'http://localhost:5173');

/** An address inside the cluster; null where the site runs by itself. */
function optionalUrl(name: string): string | null {
  const value = process.env[name]?.trim().replace(/\/$/, '');
  if (!value) return null;
  if (isWebUrl(value)) return value;
  throw new Error(`${name} must be an absolute URL, not "${value}"`);
}

/** The public backend role's HTTP and RPC listeners. */
export const backendUrl = () => optionalUrl('BACKEND_URL');
export const backendRpcUrl = () => optionalUrl('BACKEND_RPC_URL');

/** The collector's endpoint for browsers; null turns their telemetry off. */
export const otlpBrowserUrl = () => optionalUrl('OTLP_BROWSER_URL');
/** What was built, e.g. a commit: the `service.version` of the telemetry. */
export const release = () => process.env.HARBOR_RELEASE?.trim() || 'dev';

/** GitHub's list of releases, as its API gives it. */
export const releasesUrl = () =>
  optionalUrl('RELEASES_URL') ??
  'https://api.github.com/repos/JieWei-114/Tropis/releases?per_page=20';

/** The API key this server signs with; null when it has none. */
export function trackKey(): { keyId: string; secret: string } | null {
  const keyId = process.env.TRACK_API_KEY_ID?.trim();
  const secret = process.env.TRACK_API_SECRET?.trim();
  return keyId && secret ? { keyId, secret } : null;
}
