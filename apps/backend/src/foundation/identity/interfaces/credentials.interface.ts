/** Identity at an OAuth provider, for accounts that have no password. */
export interface ProviderIdentity {
  provider: string;
  providerId: string;
}

/** What a new account signs in with, ready to store. */
export type NewCredentials = { passwordHash: string } | ProviderIdentity;
