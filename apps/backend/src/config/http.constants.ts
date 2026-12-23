/** Global HTTP route prefix (setGlobalPrefix and the auth throttler scope). */
export const API_PREFIX = 'api';

/**
 * Largest request body or RPC message accepted (1 MiB), on HTTP (body
 * parsers) and RPC (readMaxBytes) alike, so neither transport is the larger
 * memory-exhaustion surface.
 */
export const REQUEST_MAX_BYTES = 1024 * 1024;
