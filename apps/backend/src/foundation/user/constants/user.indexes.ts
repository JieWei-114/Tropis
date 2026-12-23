import type { IndexSpec } from '../../../infrastructure/documents/indexes';

/** The users collection (Mongoose's name for the User model). */
export const USER_COLLECTION = 'users';

/** Live rows: a soft-deleted user keeps its document but no index slot. */
const LIVE = { deletedAt: null } as const;

/**
 * Email is unique per tenant among live users: findByEmail, the sign-up
 * and login lookups, and the create race (two concurrent sign-ups with one
 * email: one wins, the other gets ALREADY_EXISTS from E11000). Partial on
 * live rows, so a soft-deleted user does not reserve its email forever.
 * The name is the one the driver generated when autoIndex first built it,
 * so existing databases already have it.
 */
export const USER_EMAIL_INDEX: IndexSpec = {
  name: 'tenantId_1_email_1',
  key: { tenantId: 1, email: 1 },
  unique: true,
  partialFilterExpression: LIVE,
};

/**
 * One live account per provider identity, from when `users` held it. It is
 * in `credentials` now (foundation/identity); migration 0001 still builds
 * this one, because it proves the identities unique before 0006 copies them,
 * and the contract step (scripts/drop-user-credential-fields.ts) drops it.
 */
export const USER_PROVIDER_INDEX: IndexSpec = {
  name: 'users_tenant_provider_live_unique',
  key: { tenantId: 1, provider: 1, providerId: 1 },
  unique: true,
  partialFilterExpression: { provider: { $type: 'string' }, deletedAt: null },
};

/**
 * A tenant's live users in _id order, either direction: findAll (newest
 * first), findRolesPage (oldest first) and their counts, without a
 * blocking sort.
 */
export const USER_LIST_INDEX: IndexSpec = {
  name: 'users_tenant_live_by_id',
  key: { tenantId: 1, _id: 1 },
  partialFilterExpression: LIVE,
};

/**
 * One live user per create request: findByIdempotencyKey on a repeated
 * create, and the race of a request and its retry arriving together (the
 * loser's E11000 resolves to the winner's user). Partial on live users
 * that were created with a key, so a deleted user frees it.
 */
export const USER_IDEMPOTENCY_INDEX: IndexSpec = {
  name: 'users_tenant_idempotency_live_unique',
  key: { tenantId: 1, idempotencyRequester: 1, idempotencyKey: 1 },
  unique: true,
  partialFilterExpression: {
    idempotencyKey: { $type: 'string' },
    deletedAt: null,
  },
};

/**
 * Deleted users of a tenant by deletion time: the daily anonymization
 * (UserRetentionJob) finds those deleted before the retention cutoff. Partial
 * on deleted rows only, so it stays as small as the deleted set and live
 * writes never touch it. Created by migration 0005, not listed in
 * USER_INDEXES (0001 has already run where it matters).
 */
export const USER_DELETED_INDEX: IndexSpec = {
  name: 'users_tenant_deleted_at',
  key: { tenantId: 1, deletedAt: 1 },
  partialFilterExpression: { deletedAt: { $type: 'date' } },
};

export const USER_INDEXES: readonly IndexSpec[] = [
  USER_EMAIL_INDEX,
  USER_LIST_INDEX,
  USER_IDEMPOTENCY_INDEX,
];

/** Without these the store accepts duplicates, so boot fails when one is missing. */
export const USER_REQUIRED_INDEXES: readonly IndexSpec[] = [
  USER_EMAIL_INDEX,
  USER_IDEMPOTENCY_INDEX,
];
