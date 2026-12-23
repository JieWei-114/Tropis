/**
 * Page tokens (AIP-158). A token is opaque to clients: they pass back the
 * `next_page_token` of one response as the `page_token` of the next request
 * and never build or parse one. Servers that page by offset encode the
 * offset of the next page with these helpers.
 */

/** Default and maximum page sizes for list methods without their own. */
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

const PREFIX = 'o:';

function toBase64Url(text: string): string {
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(token: string): string {
  const b64 = token.replace(/-/g, '+').replace(/_/g, '/');
  return atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
}

/** Opaque token for the page that starts at `offset`. */
export function encodeOffsetPageToken(offset: number): string {
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new RangeError(`page offset must be a non-negative integer`);
  }
  return toBase64Url(`${PREFIX}${offset}`);
}

/**
 * Offset of a page token: 0 for an empty token, undefined for one this
 * server did not issue (the caller rejects it as an invalid argument).
 */
export function decodeOffsetPageToken(token: string): number | undefined {
  if (token === '') return 0;
  let text: string;
  try {
    text = fromBase64Url(token);
  } catch {
    return undefined;
  }
  if (!text.startsWith(PREFIX)) return undefined;
  const digits = text.slice(PREFIX.length);
  if (!/^\d{1,15}$/.test(digits)) return undefined;
  return Number(digits);
}

const KEYSET_PREFIX = 'k:';

/** Where a keyset page continues: after the row `after`, `served` rows in. */
export interface KeysetPosition {
  /** Sort key of the last row the previous page returned. */
  after: string;
  /** Rows returned by the pages before, so a last page knows the total. */
  served: number;
}

/** Opaque token for the keyset page that continues after `position`. */
export function encodeKeysetPageToken(position: KeysetPosition): string {
  if (!Number.isSafeInteger(position.served) || position.served < 0) {
    throw new RangeError('served must be a non-negative integer');
  }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(position.after)) {
    throw new RangeError('after must be a url-safe key of at most 64 chars');
  }
  return toBase64Url(`${KEYSET_PREFIX}${position.served}:${position.after}`);
}

/**
 * A page token this server issued: an offset (`o:`, from servers that page
 * by offset, and from tokens a client still holds across a switch to
 * keyset paging), a keyset position (`k:`), or undefined for anything else
 * (the caller rejects it as an invalid argument). An empty token is the
 * first page, offset 0.
 */
export function decodePageToken(
  token: string,
): { offset: number } | { keyset: KeysetPosition } | undefined {
  const offset = decodeOffsetPageToken(token);
  if (offset !== undefined) return { offset };
  let text: string;
  try {
    text = fromBase64Url(token);
  } catch {
    return undefined;
  }
  const match = /^k:(\d{1,15}):([A-Za-z0-9_-]{1,64})$/.exec(text);
  if (!match) return undefined;
  return { keyset: { served: Number(match[1]), after: match[2] } };
}

/** A requested page size clamped to [1, max]; 0 or negative selects `fallback`. */
export function resolvePageSize(
  requested: number | undefined,
  fallback = DEFAULT_PAGE_SIZE,
  max = MAX_PAGE_SIZE,
): number {
  if (!requested || requested <= 0) return Math.min(fallback, max);
  return Math.min(Math.trunc(requested), max);
}
