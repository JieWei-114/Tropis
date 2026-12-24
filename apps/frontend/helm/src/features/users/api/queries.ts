import {
  infiniteQueryOptions,
  useInfiniteQuery,
  useQuery,
} from '@tanstack/react-query';
import {
  avatarUrl,
  findSimilarUsers,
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

/** Where every user is on the similarity map; only read while it is open. */
export function useUserPoints(enabled: boolean) {
  return useQuery({
    queryKey: userKeys.points(),
    queryFn: ({ signal }) => listUserPoints({ signal }),
    enabled,
    staleTime: 60_000,
  });
}
