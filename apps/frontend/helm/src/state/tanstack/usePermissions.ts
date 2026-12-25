import { queryOptions, useQuery } from '@tanstack/react-query';
import { fetchCurrentUser } from '../../lib/api';
import { useAuthStore } from '../zustand/authStore';

/** The permissions the console shows something by (policy/authz.rego). */
export type Permission =
  | 'analytics:export'
  | 'analytics:read'
  | 'analytics:write'
  | 'audit:list'
  | 'membership:read'
  | 'ops:list'
  | 'ops:redrive'
  | 'points:read'
  | 'points:write'
  | 'user:create'
  | 'user:list'
  | 'user:manage_roles';

/** Who is signed in; dropped with the cache when that changes. */
export const meQuery = queryOptions({
  queryKey: ['me'],
  queryFn: ({ signal }) => fetchCurrentUser({ signal }),
});

/**
 * What someone's roles let them open. Undefined while that is not known, or
 * could not be read: a page is then shown, and the server's answer decides.
 */
export function usePermissions(): readonly string[] | undefined {
  const authed = useAuthStore((s) => s.authed);
  return useQuery({ ...meQuery, enabled: authed }).data?.permissions;
}

/** The features the console can hide when they are switched off (feature flags). */
export type SwitchableFeature = 'similar-users';

/**
 * Whether a feature is switched off, as the server said when it last told who
 * is signed in. False while that is not known: a flag is on by default, and
 * the server refuses what is off.
 */
export function useSwitchedOff(feature: SwitchableFeature): boolean {
  const authed = useAuthStore((s) => s.authed);
  const me = useQuery({ ...meQuery, enabled: authed }).data;
  return me?.featuresOff.includes(feature) ?? false;
}

/**
 * Whether the signed-in user may do something, asked of the server: the
 * policy lists what their roles grant, so no rule about roles is repeated
 * here. It decides what the console shows, never what the user may do: the
 * server checks every call. False until the answer arrives, so a control
 * appears late rather than wrongly.
 */
export function useCan(permission: Permission): boolean {
  const authed = useAuthStore((s) => s.authed);
  const permissions = usePermissions();
  return authed && (permissions?.includes(permission) ?? false);
}
