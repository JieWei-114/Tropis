/**
 * TANSTACK QUERY — User Queries & Mutations
 *
 * useQuery  = read data (fetch + cache + background refetch)
 * useMutation = write data (create/update/delete + cache invalidation)
 *
 * Key differences from local state + Zustand:
 *   ✅ Automatic background refetch when window is focused
 *   ✅ Deduplication — two components using the same query share one request
 *   ✅ onSuccess invalidation — create user → list auto-refetches
 *   ✅ Optimistic updates possible (show result before server confirms)
 *   ✅ Loading/error/stale states built-in
 *   ✅ Parallel queries with useQueries
 */

import {
  useInfiniteQuery,
  useQuery,
  useMutation,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import {
  listUsers,
  createUser,
  updateUser,
  deleteUser,
  searchUsers,
  findSimilarUsers,
  uploadAvatar,
  type User,
  type UserPage,
  type CreateUserPayload,
  type ReplaceUserPayload,
} from '../../lib/api';
import { useTranslation } from 'react-i18next';
import { queryKeys } from './queryClient';
import { useToastStore } from '../zustand/toastStore';

// ── Read ──────────────────────────────────────────────────────────────────────

const PAGE_SIZE = 20;

type UserPages = InfiniteData<UserPage, string>;

/**
 * The directory, a page at a time: `fetchNextPage` follows `nextPageToken`
 * until the server returns an empty one. Every page carries `totalSize`.
 */
export function useUsers() {
  return useInfiniteQuery({
    queryKey: queryKeys.users.list(),
    // The signal cancels the request when the query is no longer wanted
    // (unmount, a newer key); the SDK rejects with the abort, not a failure.
    queryFn: ({ pageParam, signal }) =>
      listUsers({ pageSize: PAGE_SIZE, pageToken: pageParam }, { signal }),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextPageToken || undefined,
    // staleTime from queryClient default (30s) — won't refetch if data is fresh
  });
}

/**
 * Edits the users of every loaded page in the list cache; `totalChange`
 * moves the total along with a row added or removed. Nothing is loaded yet:
 * nothing to edit.
 */
function editListedUsers(
  qc: QueryClient,
  edit: (users: User[], pageIndex: number) => User[],
  totalChange = 0,
): void {
  qc.setQueryData<UserPages>(queryKeys.users.list(), (old) =>
    old
      ? {
          ...old,
          pages: old.pages.map((page, i) => ({
            ...page,
            users: edit(page.users, i),
            totalSize: page.totalSize + totalChange,
          })),
        }
      : old,
  );
}

export function useUserSearch(query: string) {
  return useQuery({
    queryKey: queryKeys.users.search(query),
    queryFn: ({ signal }) => searchUsers(query, undefined, { signal }),
    enabled: query.trim().length > 0, // only runs when query is non-empty
    staleTime: 10_000,
  });
}

export function useSimilarUsers(userId: string | null) {
  return useQuery({
    queryKey: queryKeys.users.similar(userId ?? ''),
    queryFn: ({ signal }) => findSimilarUsers(userId!, undefined, { signal }),
    enabled: !!userId,
    staleTime: 60_000, // vectors change rarely
  });
}

// ── Write ─────────────────────────────────────────────────────────────────────

/** Id prefix of a row shown before the server has created it. */
const PENDING_ID_PREFIX = 'pending:';

/** A row the server has not created yet: it has no real id to act on. */
export function isPendingUser(user: Pick<User, 'id'>): boolean {
  return user.id.startsWith(PENDING_ID_PREFIX);
}

export function useCreateUser() {
  const qc = useQueryClient();
  const push = useToastStore((s) => s.push);
  const { t } = useTranslation();

  return useMutation({
    // Wrapped: a mutation passes its own context as a second argument.
    mutationFn: (body: CreateUserPayload) => createUser(body),

    // Optimistic update — show the new user before the server answers. The
    // row takes only what the table shows: the payload also holds the
    // password, which must not sit in the query cache. Its id is unique, so
    // two creates in flight do not collide.
    onMutate: async (newUser) => {
      await qc.cancelQueries({ queryKey: queryKeys.users.list() });
      const pendingId = `${PENDING_ID_PREFIX}${crypto.randomUUID()}`;
      const row: User = {
        id: pendingId,
        name: newUser.name,
        email: newUser.email,
        age: newUser.age ?? 0,
        status: 'active',
        loginCount: 0,
        roles: [],
      };
      editListedUsers(qc, (users, i) => (i === 0 ? [row, ...users] : users), 1);
      return { pendingId };
    },

    onError: (_err, _vars, context) => {
      // Remove only this create's row: restoring a snapshot would also drop
      // the row of another create still in flight.
      editListedUsers(
        qc,
        (users) => users.filter((u) => u.id !== context?.pendingId),
        -1,
      );
      push({
        type: 'error',
        title: t('toasts.users.createFailed'),
        message: t('toasts.users.createFailedBody'),
      });
    },

    onSuccess: (user) => {
      // Invalidate so real server data replaces the optimistic entry
      void qc.invalidateQueries({ queryKey: queryKeys.users.list() });
      push({
        type: 'success',
        title: t('toasts.users.created'),
        message: t('toasts.users.createdBody', { name: user.name }),
      });
    },
  });
}

export function useReplaceUser() {
  const qc = useQueryClient();
  const push = useToastStore((s) => s.push);
  const { t } = useTranslation();

  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: ReplaceUserPayload }) =>
      // An age left empty clears it, so it is always sent.
      updateUser(id, { ...data, age: data.age ?? 0 }),

    onSuccess: (user) => {
      // Update both the list and the individual detail cache
      void qc.invalidateQueries({ queryKey: queryKeys.users.list() });
      qc.setQueryData(queryKeys.users.detail(user.id), user);
      push({
        type: 'info',
        title: t('toasts.users.saved'),
        message: t('toasts.users.savedBody', { name: user.name }),
      });
    },
  });
}

export function useDeleteUser() {
  const qc = useQueryClient();
  const push = useToastStore((s) => s.push);
  const { t } = useTranslation();

  return useMutation({
    mutationFn: (id: string) => deleteUser(id),

    onSuccess: (_data, id) => {
      // Remove from list cache immediately without re-fetch
      editListedUsers(qc, (users) => users.filter((u) => u.id !== id), -1);
      qc.removeQueries({ queryKey: queryKeys.users.detail(id) });
      push({ type: 'warning', title: t('toasts.users.deleted') });
    },
  });
}

export function useUploadAvatar() {
  const qc = useQueryClient();
  const push = useToastStore((s) => s.push);
  const { t } = useTranslation();

  return useMutation({
    mutationFn: ({ userId, file }: { userId: string; file: File }) =>
      uploadAvatar(userId, file),

    onSuccess: (url, { userId }) => {
      // Update the cached user object so avatarUrl is immediately available
      editListedUsers(qc, (users) =>
        users.map((u) => (u.id === userId ? { ...u, avatarUrl: url } : u)),
      );
      qc.setQueryData(
        queryKeys.users.detail(userId),
        (old: User | undefined) => (old ? { ...old, avatarUrl: url } : old),
      );
      push({ type: 'success', title: t('toasts.users.avatarUploaded') });
    },

    onError: () => {
      push({ type: 'error', title: t('toasts.users.avatarFailed') });
    },
  });
}
