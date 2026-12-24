/**
 * Site-wide constants for the public site (harbor), and the URLs that differ
 * per environment. Those are read when a request is served, not when the site
 * is built (`NEXT_PUBLIC_*` would be), so one image runs everywhere; pages that
 * use them therefore render per request (`dynamic` in app/layout.tsx).
 */
export const SITE_NAME = 'Tropis';
export const SITE_DESCRIPTION =
  'Tropis — the keel. The foundation every product is built on.';

/** An empty value counts as unset; only `next dev` and tests have a default. */
function urlOf(name: 'SITE_URL' | 'CONSOLE_URL', local: string): string {
  const value = process.env[name]?.trim().replace(/\/$/, '') ?? '';
  if (URL.canParse(value)) return value;
  if (value || process.env.NODE_ENV === 'production') {
    throw new Error(`${name} must be an absolute URL, not "${value}"`);
  }
  return local;
}

/** This site's own origin: canonical, Open Graph and sitemap URLs. */
export const siteUrl = () => urlOf('SITE_URL', 'http://localhost:4000');
/** Where the "Open the console" link points: helm. */
export const consoleUrl = () => urlOf('CONSOLE_URL', 'http://localhost:8088');
