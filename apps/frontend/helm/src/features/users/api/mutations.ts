import {
  useMutation,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  createUser,
  deleteUser,
  setUserRoles,
  updateUser,
  uploadAvatar,
  type CreateUserPayload,
  type ReplaceUserPayload,
  type User,
  type UserPage,
} from '../../../lib/api';
import { parseApiError } from '../../../lib/error';
import {
  createdKey,
  savedKey,
  useToastStore,
} from '../../../state/zustand/toastStore';
import type { Role } from '../roles';
import { userKeys } from './keys';

type UserPages = InfiniteData<UserPage, string>;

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
  qc.setQueryData<UserPages>(userKeys.list(), (old) =>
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
      await qc.cancelQueries({ queryKey: userKeys.list() });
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
      void qc.invalidateQueries({ queryKey: userKeys.list() });
      push({
        key: createdKey(user.id),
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
      void qc.invalidateQueries({ queryKey: userKeys.list() });
      qc.setQueryData(userKeys.detail(user.id), user);
      push({
        key: savedKey(user.id),
        type: 'success',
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
      qc.removeQueries({ queryKey: userKeys.detail(id) });
      push({ type: 'success', title: t('toasts.users.deleted') });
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
      qc.setQueryData(userKeys.detail(userId), (old: User | undefined) =>
        old ? { ...old, avatarUrl: url } : old,
      );
      push({ type: 'success', title: t('toasts.users.avatarUploaded') });
    },

    onError: () => {
      push({ type: 'error', title: t('toasts.users.avatarFailed') });
    },
  });
}

/** Replaces every role a user has. */
export function useSetUserRoles() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, roles }: { id: string; roles: Role[] }) => {
      try {
        return await setUserRoles(id, roles);
      } catch (err) {
        // The problem's detail or title, never a bare status.
        throw new Error(parseApiError(err).message);
      }
    },
    // Every list of users shows roles: the directory, a search, neighbours.
    onSuccess: () => qc.invalidateQueries({ queryKey: userKeys.all() }),
  });
}
