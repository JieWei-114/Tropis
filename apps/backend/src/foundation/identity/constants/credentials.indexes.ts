import type { IndexSpec } from '../../../infrastructure/documents/indexes';

/** How each account signs in; one document per account, with the account's id. */
export const CREDENTIALS_COLLECTION = 'credentials';

/**
 * One live account per provider identity in a tenant: the lookup of an OAuth
 * sign-in, and the race of two concurrent first sign-ins with the same
 * provider account (without it, both create a user). Partial, so a password
 * account takes no slot and a deleted account frees its identity.
 */
export const CREDENTIALS_PROVIDER_INDEX: IndexSpec = {
  name: 'credentials_tenant_provider_live_unique',
  key: { tenantId: 1, provider: 1, providerId: 1 },
  unique: true,
  partialFilterExpression: { provider: { $type: 'string' }, deletedAt: null },
};
