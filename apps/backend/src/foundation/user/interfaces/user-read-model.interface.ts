import type { TenantId } from '../../../kernel/keyspace';

/** A user as a read model outside this unit is told of them. */
export interface ReadModelUser {
  userId: string;
  /** The user who added them, when somebody did. */
  invitedBy?: string;
  /** Deleted ones are told too, so what is left of them goes. */
  deleted: boolean;
}

/**
 * A read model of the users that another unit owns, registered with
 * UserReadModels so that a rebuild reaches it.
 */
export interface UserReadModel {
  /** Brings what it holds of one user in line; repeated, it changes nothing. */
  writeUser(tenantId: TenantId, user: ReadModelUser): Promise<void>;
}
