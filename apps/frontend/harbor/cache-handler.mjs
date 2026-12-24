import { createHash } from 'node:crypto';
import { contentSecurityPolicy } from './lib/csp.mjs';

const INLINE_SCRIPT = /<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g;

/** The policy for one finished page: the hash of every inline script in it. */
export function policyFor(html) {
  const hashes = [...html.matchAll(INLINE_SCRIPT)].map(
    ([, code]) =>
      `'sha256-${createHash('sha256').update(code).digest('base64')}'`,
  );
  return contentSecurityPolicy([...new Set(hashes)]);
}

const MAX_ENTRIES = 200;
/** Newest last, so the first is the one to drop. Shared by every instance:
 *  Next makes one per request. */
const entries = new Map();

/**
 * Where Next keeps rendered pages and fetched data, instead of its files: the
 * container's file system is read-only, and a page gets its policy the moment
 * it is stored. Each pod keeps its own copy, gone with the pod, so a new
 * release never serves the pages of the last one.
 */
export default class CacheHandler {
  async get(key) {
    const entry = entries.get(key);
    if (!entry) return null;
    entries.delete(key);
    entries.set(key, entry);
    return entry;
  }

  async set(key, value) {
    if (value?.kind === 'APP_PAGE' && typeof value.html === 'string') {
      // The very object the response in progress reads its headers from.
      value.headers ??= {};
      value.headers['content-security-policy'] = policyFor(value.html);
    }
    entries.delete(key);
    entries.set(key, { value, lastModified: Date.now() });
    if (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value);
  }

  // Nothing here is tagged, so whatever asks for it gets everything fresh.
  async revalidateTag() {
    entries.clear();
  }

  resetRequestCache() {}
}
