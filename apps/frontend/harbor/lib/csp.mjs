/**
 * The Content-Security-Policy, with the sources its scripts may come from.
 * Next puts inline scripts into every page (its data), and each page says
 * which of them are its own, so a script somebody else got into the page
 * does not run ('unsafe-inline' would allow any):
 *
 *   - a page rendered per request carries a nonce, a new one each time
 *     (middleware.ts);
 *   - a cached page is the same for everyone, so a nonce in it would be no
 *     secret. It names the hash of each script instead (cache-handler.mjs).
 *
 * @param {string[]} scripts e.g. ["'nonce-…'"]
 */
export function contentSecurityPolicy(scripts = []) {
  const dev = process.env.NODE_ENV === 'development';
  return [
    "default-src 'self'",
    // The dev server evaluates code and inlines its styles.
    `script-src 'self' ${dev ? "'unsafe-inline' 'unsafe-eval'" : scripts.join(' ')}`.trim(),
    `style-src 'self'${dev ? " 'unsafe-inline'" : ''}`,
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self'${dev ? ' ws:' : ''}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}
