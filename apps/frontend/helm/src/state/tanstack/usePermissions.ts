import { queryOptions, useQuery } from '@tanstack/react-query';
import { fetchCurrentUser } from '../../lib/api';
import { useAuthStore } from '../zustand/authStore';

/** The permissions the console shows something by (policy/authz.rego). */
export type Permission =
  | 'analytics:write'
  | 'points:write'
  | 'user:create'
  | 'user:manage_roles';

/** Who is signed in; dropped with the cache when that changes. */
export const meQuery = queryOptions({
  queryKey: ['me'],
  queryFn: ({ signal }) => fetchCurrentUser({ signal }),
});

/**
 * Whether the signed-in user may do something, asked of the server: the
 * policy lists what their roles grant, so no rule about roles is repeated
 * here. It decides what the console shows, never what the user may do: the
 * server checks every call. False until the answer arrives, so a control
 * appears late rather than wrongly.
 */
export function useCan(permission: Permission): boolean {
  const authed = useAuthStore((s) => s.authed);
  const { data } = useQuery({ ...meQuery, enabled: authed });
  return authed && (data?.permissions.includes(permission) ?? false);
}
