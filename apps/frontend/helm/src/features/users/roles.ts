/** What a tenant's admin can give; `operator` is not among them. */
export const ROLES = ['admin', 'editor', 'viewer', 'member'] as const;
export type Role = (typeof ROLES)[number];
