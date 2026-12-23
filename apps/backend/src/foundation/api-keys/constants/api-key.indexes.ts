import type { IndexSpec } from '../../../infrastructure/documents/indexes';

/** Partner API keys; the document id is the key id. */
export const API_KEY_COLLECTION = 'api_keys';

/** The admin's list: the keys of one tenant, newest first. */
export const API_KEY_TENANT_INDEX: IndexSpec = {
  name: 'api_keys_tenant_created',
  key: { tenantId: 1, createdAt: -1 },
};
