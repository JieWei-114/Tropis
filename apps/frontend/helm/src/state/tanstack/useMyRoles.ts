import { useQuery } from '@tanstack/react-query';
import { fetchCurrentUser } from '../../lib/api';
import { useAuthStore } from '../zustand/authStore';
import { queryKeys } from './queryClient';

const NONE: string[] = [];

/**
 * The signed-in user's roles, asked of the server (the access token carries
 * none). They decide what the console shows, never what the user may do: the
 * server checks every call. No roles until the answer arrives, so an admin
 * control appears late rather than wrongly.
 */
export function useMyRoles(): string[] {
  const authed = useAuthStore((s) => s.authed);
  const { data } = useQuery({
    queryKey: queryKeys.me(),
    queryFn: ({ signal }) => fetchCurrentUser({ signal }),
    enabled: authed,
  });
  return (authed && data?.roles) || NONE;
}
