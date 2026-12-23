/**
 * Domain enums for the user module.
 *
 * They live in constants/ rather than in the schema because they cross the API
 * boundary: controllers, DTOs and guards all need them, while the schema is a
 * persistence detail that must not leak past the service layer (see the
 * `controllers-not-into-schemas` rule in .dependency-cruiser.cjs). The schema
 * imports them from here, not the other way round.
 */

export enum UserStatus {
  ACTIVE = 'active',
  INACTIVE = 'inactive',
}

/** Who may do what is policy/authz.rego. */
export enum UserRole {
  /** Runs the platform across tenants. Granted by a script only (make promote-operator). */
  OPERATOR = 'operator',
  ADMIN = 'admin',
  EDITOR = 'editor',
  VIEWER = 'viewer',
  MEMBER = 'member',
}

/** The roles a tenant's admin may give: those that end at the tenant. */
export const TENANT_ROLES: readonly UserRole[] = [
  UserRole.ADMIN,
  UserRole.EDITOR,
  UserRole.VIEWER,
  UserRole.MEMBER,
];
