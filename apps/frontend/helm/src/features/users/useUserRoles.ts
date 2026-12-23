/**
 * USERS FEATURE — role management.
 *
 * A user carries their roles (UserAdminService), so there is nothing extra to
 * read; this hook changes them. Changing roles needs `user:manage_roles`,
 * which the policy grants to `admin` only.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { setUserRoles } from '../../lib/api';
import { queryKeys } from '../../state/tanstack/queryClient';
import { useMyRoles } from '../../state/tanstack/useMyRoles';
import { parseApiError } from '../../lib/error';

/** What a tenant's admin can give; `operator` is not among them. */
export const ROLES = ['admin', 'editor', 'viewer', 'member'] as const;
export type Role = (typeof ROLES)[number];

export function useUserRoles() {
  const queryClient = useQueryClient();
  const isAdmin = useMyRoles().includes('admin');

  const setRoles = useMutation({
    mutationFn: async ({ id, roles }: { id: string; roles: Role[] }) => {
      try {
        return await setUserRoles(id, roles);
      } catch (err) {
        // The problem's detail or title, never a bare status.
        throw new Error(parseApiError(err).message);
      }
    },
    // Every list of users shows roles: the directory, a search, neighbours.
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.users.all() }),
  });

  return { setRoles, isAdmin };
}
