import { UserRole, UserStatus } from '../schemas/user.schema';

export interface IUserResponse {
  id: string;
  name: string;
  email: string;
  age?: number;
  status: UserStatus;
  roles: UserRole[];
  loginCount: number;
  /** ISO 8601 UTC. */
  createdAt?: string;
  updatedAt?: string;
}

/** An account with what sessions depend on; never sent over the wire. */
export interface IUserAccount extends IUserResponse {
  tenantId: string;
  /** Bumped on a password, email, role or status change; older tokens stop working. */
  tokenVersion: number;
}

export interface UserRolesPage {
  items: { userId: string; roles: string[] }[];
  /** Empty on the last page. */
  nextPageToken: string;
  totalSize: number;
}
