/** What the policy (policy/authz.rego) calls this resource. */
export const POINTS_RESOURCE = 'points';

export const POINTS_ERASURE_SUBSCRIPTION = 'points-user-erasure-sub';

/** Largest single entry, so a slip of a zero or two is refused. */
export const POINTS_PER_ENTRY_MAX = 1_000_000;
/** Largest balance; stays within the contract's int32. */
export const POINTS_BALANCE_MAX = 1_000_000_000;

/**
 * A snapshot after every this many entries, so a balance costs one snapshot
 * and at most this many entries to read, however long the history is.
 */
export const POINTS_SNAPSHOT_EVERY = 50;
