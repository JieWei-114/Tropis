import {
  infiniteQueryOptions,
  keepPreviousData,
  queryOptions,
  useInfiniteQuery,
  useQuery,
} from '@tanstack/react-query';
import {
  getPointsAccount,
  getUser,
  listPointsEntries,
  listUsers,
  searchUsers,
} from '../../../lib/api';

const ENTRIES = 20;
const PEOPLE = 12;

/** Invalidating `person` refetches all that one person's page shows. */
export const pointsKeys = {
  person: (userId: string) => ['points', userId] as const,
};

/** Who can be chosen: the first of the directory, or what a search finds. */
export const peopleQuery = (search: string) =>
  queryOptions({
    queryKey: ['points-people', search],
    queryFn: async ({ signal }) =>
      search
        ? searchUsers(search, PEOPLE, { signal })
        : (await listUsers({ pageSize: PEOPLE }, { signal })).users,
    placeholderData: keepPreviousData, // no blink while typing
  });

export const usePeople = (search: string) => useQuery(peopleQuery(search));

/** The one chosen, who need not be in the list (a link, another search). */
export const usePerson = (userId: string) =>
  useQuery({
    queryKey: ['points-person', userId],
    queryFn: ({ signal }) => getUser(userId, { signal }),
    enabled: userId !== '',
  });

/** What they have, or had at the end of `day` (YYYY-MM-DD, local time). */
export const usePointsAccount = (userId: string, day = '') =>
  useQuery({
    queryKey: [...pointsKeys.person(userId), 'account', day],
    queryFn: ({ signal }) =>
      getPointsAccount(
        userId,
        day ? new Date(`${day}T23:59:59.999`) : undefined,
        { signal },
      ),
  });

const entriesQuery = (userId: string) =>
  infiniteQueryOptions({
    queryKey: [...pointsKeys.person(userId), 'entries'],
    queryFn: ({ pageParam, signal }) =>
      listPointsEntries(
        { userId, pageSize: ENTRIES, pageToken: pageParam },
        { signal },
      ),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextPageToken || undefined,
  });

export const usePointsEntries = (userId: string) =>
  useInfiniteQuery(entriesQuery(userId));
