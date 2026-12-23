/** Global HTTP route prefix (setGlobalPrefix and the auth throttler scope). */
export const API_PREFIX = 'api';

/** The JWKS route, the one path outside API_PREFIX. */
export const JWKS_PATH = '.well-known/jwks.json';

/**
 * Largest request body or RPC message accepted (1 MiB), on HTTP (body
 * parsers) and RPC (readMaxBytes) alike, so neither transport is the larger
 * memory-exhaustion surface.
 */
export const REQUEST_MAX_BYTES = 1024 * 1024;
