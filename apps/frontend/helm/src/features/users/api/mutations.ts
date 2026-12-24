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
  type UserPoint,
} from '../../../lib/api';
import { errorMessage } from '../../../lib/error';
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

/**
 * Edits one person everywhere they are shown: the directory, every search,
 * every list of neighbours. Asking for a search again does not do it, as the
 * search engine hears of a change a moment later.
 */
function editShownUsers(
  qc: QueryClient,
  edit: (users: User[]) => User[],
  totalChange = 0,
): void {
  editListedUsers(qc, edit, totalChange);
  for (const key of ['search', 'similar']) {
    qc.setQueriesData<User[]>({ queryKey: ['users', key] }, (old) =>
      old ? edit(old) : old,
    );
  }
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

  // A failure is told by the form, which stays open with what was typed.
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
        createdAt: null,
        updatedAt: null,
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
      editShownUsers(qc, (users) =>
        users.map((u) => (u.id === user.id ? user : u)),
      );
      void qc.invalidateQueries({ queryKey: userKeys.list() });
      void qc.invalidateQueries({ queryKey: userKeys.points() });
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
      editShownUsers(qc, (users) => users.filter((u) => u.id !== id), -1);
      qc.setQueryData<UserPoint[]>(userKeys.points(), (old) =>
        old?.filter((p) => p.userId !== id),
      );
      push({ type: 'success', title: t('toasts.users.deleted') });
    },
    onError: (err) =>
      push({
        type: 'error',
        title: t('toasts.users.deleteFailed'),
        message: errorMessage(err),
      }),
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
      qc.setQueryData(userKeys.avatar(userId), url);
      push({ type: 'success', title: t('toasts.users.avatarUploaded') });
    },

    onError: (err) =>
      push({
        type: 'error',
        title: t('toasts.users.avatarFailed'),
        message: errorMessage(err),
      }),
  });
}

/** Replaces every role a user has. */
export function useSetUserRoles() {
  const qc = useQueryClient();
  const push = useToastStore((s) => s.push);
  const { t } = useTranslation();
  return useMutation({
    mutationFn: ({ id, roles }: { id: string; roles: Role[] }) =>
      setUserRoles(id, roles),
    onError: (err) =>
      push({
        type: 'error',
        title: t('toasts.users.roleFailed'),
        message: errorMessage(err),
      }),
    // Every list of users shows roles: the directory, a search, neighbours.
    onSuccess: () => qc.invalidateQueries({ queryKey: userKeys.all() }),
  });
}
