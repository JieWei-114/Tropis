import {
  infiniteQueryOptions,
  useInfiniteQuery,
  useQuery,
} from '@tanstack/react-query';
import {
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
    queryFn: ({ signal }) => searchUsers(query, undefined, { signal }),
    enabled: query.trim().length > 0, // only runs when query is non-empty
    staleTime: 10_000,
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

/** Where every user is on the similarity map; only read while it is open. */
export function useUserPoints(enabled: boolean) {
  return useQuery({
    queryKey: userKeys.points(),
    queryFn: ({ signal }) => listUserPoints({ signal }),
    enabled,
    staleTime: 60_000,
  });
}
