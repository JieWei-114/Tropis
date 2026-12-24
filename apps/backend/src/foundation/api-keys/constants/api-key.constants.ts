/** What the policy (policy/authz.rego) calls this resource. */
export const API_KEY_RESOURCE = 'api_key';

/** Keys one tenant may hold, revoked ones included, so the list stays one page. */
export const API_KEYS_PER_TENANT_MAX = 200;

export const API_KEY_NAME_MAX = 100;
export const API_KEY_REQUESTS_PER_MINUTE_MAX = 100_000;
export const API_KEY_EXPIRY_DAYS_MAX = 3650;
/** Longest both keys of a rotation work, 30 days. */
export const API_KEY_OVERLAP_HOURS_MAX = 720;

/** A busy key writes its last use at most this often. */
export const API_KEY_USE_RESOLUTION_MS = 60 * 60 * 1000;
