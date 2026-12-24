import { defineKey } from '../../../kernel/keyspace';

/** Signed requests are valid for ±300 s around the server clock. */
export const SIGNATURE_MAX_SKEW_SECONDS = 300;

/**
 * How long a nonce is remembered. A request from a clock that runs ahead is
 * valid from 300 s before its timestamp until 300 s after it, twice the skew;
 * a little more covers the clocks of the store and of this process.
 */
export const NONCE_TTL_SECONDS = 2 * SIGNATURE_MAX_SKEW_SECONDS + 10;

/** Used request nonces: global(keyId, nonce). */
export const SIGNATURE_NONCE_KEY = defineKey({
  capability: 'dedup',
  module: 'signature',
  name: 'nonce',
  version: 'v1',
});

/** Metadata of @RequireSignature: the scope the route needs. */
export const REQUIRED_SCOPE_KEY = 'signature:scope';
