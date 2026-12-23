import type { TenantId } from '../keyspace';

export const MEMBER_DIRECTORY = Symbol('MEMBER_DIRECTORY');

/** What decides access: read from the store on every call, never cached. */
export interface MemberAccess {
  /** Only 'active' may sign in or call anything. */
  status: string;
  roles: string[];
  /** Raised by a password, email, role or status change; older tokens stop working. */
  tokenVersion: number;
}

/** An account, as far as signing it in needs to know it. */
export interface MemberAccount extends MemberAccess {
  id: string;
  email: string;
  tenantId: string;
}

/** A first sign-in with an OAuth provider. */
export interface ProviderSignup {
  provider: string;
  providerId: string;
  name: string;
  email: string;
}

/**
 * Who the members of a tenant are, for authentication. Auth depends on this
 * port, not on the user unit, so where accounts live can change without
 * touching sign-in. Implemented by UserService.
 */
export interface MemberDirectory {
  /** Null when the tenant has no such live member. */
  findMember(tenantId: TenantId, userId: string): Promise<MemberAccess | null>;
  findAccountById(
    tenantId: TenantId,
    userId: string,
  ): Promise<MemberAccount | null>;
  findAccountByEmail(
    tenantId: TenantId,
    email: string,
  ): Promise<MemberAccount | null>;
  recordLogin(tenantId: TenantId, userId: string): Promise<void>;
  /** Creates the account; the tenant must accept self sign-up. */
  signUpWithProvider(
    tenantId: TenantId,
    profile: ProviderSignup,
    clientIp: string,
  ): Promise<MemberAccount>;
}
