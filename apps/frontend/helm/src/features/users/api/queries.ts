import {
  infiniteQueryOptions,
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
} from '@tanstack/react-query';
import {
  avatarUrl,
  findSimilarUsers,
  getInvitationChain,
  listMembers,
  listUsers,
  listUserPoints,
  searchUsers,
} from '../../../lib/api';
import { userKeys } from './keys';

const PAGE_SIZE = 20;

/**
 * The directory, a page at a time: `fetchNextPage` follows `nextPageToken`
 * until the server returns an empty one. Every page carries `totalSize`.
 */
export const directoryQuery = infiniteQueryOptions({
  queryKey: userKeys.list(),
  // The signal cancels the request when the query is no longer wanted
  // (unmount, a newer key); the SDK rejects with the abort, not a failure.
  queryFn: ({ pageParam, signal }) =>
    listUsers({ pageSize: PAGE_SIZE, pageToken: pageParam }, { signal }),
  initialPageParam: '',
  getNextPageParam: (last) => last.nextPageToken || undefined,
});

export function useUsers() {
  return useInfiniteQuery(directoryQuery);
}

export function useUserSearch(query: string) {
  return useQuery({
    queryKey: userKeys.search(query),
    queryFn: ({ signal }) =>
      query ? searchUsers(query, undefined, { signal }) : [],
    staleTime: 10_000,
    // Somebody just added reaches the search engine a moment later, so an
    // empty answer is asked for again, twice.
    refetchInterval: ({ state }) =>
      query && state.data?.length === 0 && state.dataUpdateCount < 3
        ? 2_000
        : false,
    // The last search stays while the next one runs; the first has none.
    placeholderData: (shown, last) => (last?.queryKey[2] ? shown : undefined),
  });
}

export function useSimilarUsers(userId: string | null) {
  return useQuery({
    queryKey: userKeys.similar(userId ?? ''),
    queryFn: ({ signal }) => findSimilarUsers(userId!, undefined, { signal }),
    enabled: !!userId,
    staleTime: 60_000, // vectors change rarely
  });
}

/**
 * The picture of one user; null without one. The server signs the URL for an
 * hour, so it is asked again a little before that is over.
 */
export function useAvatar(userId: string, enabled: boolean) {
  return useQuery({
    queryKey: userKeys.avatar(userId),
    queryFn: ({ signal }) => avatarUrl(userId, { signal }),
    enabled,
    retry: false, // their initial does as well
    staleTime: 50 * 60_000,
    refetchOnWindowFocus: false,
    meta: { resync: false },
  });
}

/**
 * Who invited one person, back to whoever came first. The last answer stays
 * while the next one runs, so going from person to person does not blink.
 */
export function useInvitationChain(userId: string) {
  return useQuery({
    queryKey: [...userKeys.invitations(userId), 'chain'],
    queryFn: ({ signal }) => getInvitationChain(userId, { signal }),
    placeholderData: keepPreviousData,
  });
}

/** Whom one person invited, a page at a time. */
export function useInvited(userId: string) {
  return useInfiniteQuery({
    queryKey: [...userKeys.invitations(userId), 'invited'],
    queryFn: ({ pageParam, signal }) =>
      listMembers(
        { invitedBy: userId, pageSize: PAGE_SIZE, pageToken: pageParam },
        { signal },
      ),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextPageToken || undefined,
  });
}

/** Where every user is on the similarity map; only read while it is open. */
export function useUserPoints(enabled: boolean) {
  return useQuery({
    queryKey: userKeys.points(),
    queryFn: ({ signal }) => listUserPoints({ signal }),
    enabled,
    staleTime: 60_000,
  });
}
