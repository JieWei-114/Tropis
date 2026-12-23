/**
 * @tropis/sdk/server — what only a server may use. Signing needs the API
 * secret, and anything in a browser bundle is public, so it is an entry point
 * of its own: the main one cannot pull it in, and the frontends' lint forbids
 * importing this one.
 */
export {
  signRequest,
  createSignedFetch,
  type SignRequestInput,
  type SignedHeaders,
  type SignedFetchOptions,
} from '../signing/index';
