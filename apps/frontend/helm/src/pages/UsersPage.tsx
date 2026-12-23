import { useEffect, useState, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { QueryState, SkeletonRows } from '../features/errors';
import { Seo } from '../features/seo';
import { errorMessage, parseApiError } from '../lib/error';
import { useUrlState } from '../lib/useUrlState';
import {
  UserTable,
  UserModal,
  useUserRoles,
  type Role,
} from '../features/users';
import { useOnboardingWorkflows } from '../features/workflows';
import {
  useUsers,
  useUserSearch,
  useSimilarUsers,
  useCreateUser,
  useReplaceUser,
  useDeleteUser,
  useUploadAvatar,
} from '../state/tanstack/useUsersQuery';
import type { User, CreateUserPayload, ReplaceUserPayload } from '../lib/api';

/**
 * What the table shows, in the URL: the directory, a search, or the
 * neighbours of one user. A reload, Back and a shared link all bring it back.
 */
const viewSchema = z.object({
  q: z.string().trim().max(200).catch(''),
  similar: z.string().max(100).catch(''),
});
const SEARCH_DELAY_MS = 350;

export function UsersPage() {
  const { t } = useTranslation();
  // ── UI state (local — not server data) ────────────────────────────
  const [modalUser, setModalUser] = useState<User | null | 'new'>(null);
  const [lastAction, setLastAction] = useState('');
  const [{ q, similar: similarId }, setView] = useUrlState(viewSchema);
  // What is being typed; it becomes `q` once the typing pauses.
  const [typed, setTyped] = useState(q);
  const [avatarUrls, setAvatarUrls] = useState<Record<string, string>>({});
  const [avatarUser, setAvatarUser] = useState<User | null>(null);
  const [actionError, setActionError] = useState('');
  const onboarding = useOnboardingWorkflows();
  const { setRoles, isAdmin } = useUserRoles();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Server state — TanStack Query ────────────────────────────────
  const directory = useUsers();
  const allUsers = directory.data?.pages.flatMap((p) => p.users) ?? [];
  const totalUsers = directory.data?.pages[0]?.totalSize ?? 0;
  const search = useUserSearch(q);
  const similar = useSimilarUsers(similarId || null);

  const createMutation = useCreateUser();
  const replaceMutation = useReplaceUser();
  const deleteMutation = useDeleteUser();
  const uploadAvatarMutation = useUploadAvatar();

  // The one list on screen, with its own loading and error: a search that
  // failed must not read as "no users found".
  const shown = similarId
    ? similar
    : q
      ? search
      : { ...directory, data: directory.data && allUsers };

  // ── Handlers ──────────────────────────────────────────────────────

  const stopSearchTimer = () => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = null;
  };
  useEffect(() => stopSearchTimer, []);

  // `q` also changes without typing (Back, a link): the box follows it, but
  // never while something is being typed.
  useEffect(() => {
    if (!searchTimer.current) setTyped(q);
  }, [q]);

  // Replaces the entry, or Back would step through every pause in typing.
  const handleSearchChange = (text: string) => {
    setTyped(text);
    stopSearchTimer();
    const search = () => {
      searchTimer.current = null;
      setView({ q: text.trim(), similar: '' }, { replace: true });
    };
    if (text.trim()) searchTimer.current = setTimeout(search, SEARCH_DELAY_MS);
    else search();
  };

  const handleFindSimilar = (user: User) => {
    stopSearchTimer();
    setTyped('');
    setView({ similar: user.id, q: '' });
    setLastAction(t('users.actions.showingSimilarTo', { name: user.name }));
  };

  const handleClearSimilar = () => {
    setView({ similar: '' });
    setLastAction('');
  };

  const handleAvatarClick = (user: User) => {
    setAvatarUser(user);
    fileInputRef.current?.click();
  };

  // `mutate`, not `mutateAsync`: the mutation's onError already shows the
  // failure, and nothing here would catch the rejection.
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !avatarUser) return;
    const user = avatarUser;
    e.target.value = '';
    setAvatarUser(null);
    uploadAvatarMutation.mutate(
      { userId: user.id, file },
      {
        onSuccess: (url) => {
          setAvatarUrls((prev) => ({ ...prev, [user.id]: url }));
          setLastAction(t('users.actions.avatarUploaded', { name: user.name }));
        },
      },
    );
  };

  // A failed save rejects, so the modal stays open with what was typed and
  // shows the error in the form; the modal closes itself on success.
  const handleSave = async (
    data: CreateUserPayload | ReplaceUserPayload,
    method: 'POST' | 'PUT',
  ) => {
    setActionError('');
    if (method === 'POST') {
      const created = await createMutation.mutateAsync(
        data as CreateUserPayload,
      );
      setLastAction(t('users.actions.created', { name: created.name }));
    } else {
      const editingUser = modalUser as User;
      const updated = await replaceMutation.mutateAsync({
        id: editingUser.id,
        data: data as ReplaceUserPayload,
      });
      setLastAction(t('users.actions.updated', { name: updated.name }));
    }
  };

  const handleDelete = async (user: User) => {
    try {
      setActionError('');
      await deleteMutation.mutateAsync(user.id);
      setLastAction(t('users.actions.deleted', { name: user.name }));
    } catch (err) {
      setActionError(errorMessage(err));
    }
  };

  // ── Render ────────────────────────────────────────────────────────

  // Listing the directory is admin-only, so a signed-in non-admin gets a
  // PERMISSION_DENIED here. Explain what to do instead of showing the raw
  // transport message.
  const forbidden =
    directory.error !== null && parseApiError(directory.error).isAuth;
  const errorMsg = actionError || (forbidden ? t('users.adminRequired') : '');

  return (
    <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-5 px-8 py-8 max-md:px-4">
      <Seo title={t('users.title')} noindex />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-heading">{t('users.title')}</h1>
          <p className="mt-[3px] text-xs text-muted">
            gRPC{' '}
            <span className="font-mono text-primary-soft">
              UserAdminService
            </span>{' '}
            · MongoDB · Redis cache · Elasticsearch · pgvector · MinIO
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {lastAction && (
            <span className="rounded-md border border-success/25 bg-success/10 px-2.5 py-1 text-xs text-success">
              {lastAction}
            </span>
          )}
          <Button onClick={() => setModalUser('new')}>
            {t('users.newUser')}
          </Button>
        </div>
      </div>

      {/* ── Search bar ── */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-[260px] flex-1 items-center gap-2 rounded-lg border border-border bg-card px-3 py-1.5">
          <input
            aria-label={t('users.searchPlaceholder')}
            className="flex-1 border-none bg-transparent text-[13px] text-foreground outline-none placeholder:text-faint"
            placeholder={t('users.searchPlaceholder')}
            value={typed}
            onChange={(e) => handleSearchChange(e.target.value)}
          />
          {q && search.isFetching && (
            <span className="text-xs text-primary-soft">…</span>
          )}
        </div>
        {similarId && (
          <span className="rounded-md border border-primary/25 bg-primary/10 px-2.5 py-1 text-xs text-primary-soft">
            {t('users.showingSimilar')}
            <button
              className="cursor-pointer border-none bg-transparent px-1 text-xs text-primary-soft"
              onClick={handleClearSimilar}
            >
              {' '}
              {t('users.clearSimilar')}
            </button>
          </span>
        )}
      </div>

      {errorMsg && (
        <p
          role="alert"
          className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger"
        >
          {errorMsg}
        </p>
      )}

      {/* Hidden file input for avatar upload */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        style={{ display: 'none' }}
        onChange={(e) => {
          handleFileChange(e);
        }}
      />

      {!forbidden && (
        <QueryState query={shown} skeleton={<SkeletonRows rows={8} />}>
          {(users) => (
            <UserTable
              users={users}
              avatarUrls={avatarUrls}
              onboardingByUser={onboarding.byUser}
              canManageRoles={isAdmin}
              roleUpdating={setRoles.isPending}
              onChangeRole={(u, role) => {
                setRoles.mutate(
                  { id: u.id, roles: [role as Role] },
                  {
                    onSuccess: () =>
                      setLastAction(
                        t('users.actions.roleChanged', { name: u.name, role }),
                      ),
                    onError: (e: Error) => setActionError(errorMessage(e)),
                  },
                );
              }}
              onEdit={(u) => setModalUser(u)}
              onDelete={(u) => {
                void handleDelete(u);
              }}
              deletingId={
                deleteMutation.isPending ? deleteMutation.variables : undefined
              }
              onFindSimilar={handleFindSimilar}
              onUploadAvatar={handleAvatarClick}
            />
          )}
        </QueryState>
      )}

      {/* Paging belongs to the directory, not to search or similar results. */}
      {!similarId && !q && totalUsers > 0 && (
        <div className="flex items-center justify-between gap-3 text-[12px] text-muted">
          <span>
            {t('users.showingCount', {
              shown: allUsers.length,
              total: totalUsers,
            })}
          </span>
          {directory.hasNextPage && (
            <Button
              variant="outline"
              size="sm"
              disabled={directory.isFetchingNextPage}
              onClick={() => void directory.fetchNextPage()}
            >
              {directory.isFetchingNextPage
                ? t('common.loading')
                : t('users.loadMore')}
            </Button>
          )}
        </div>
      )}

      {similarId && similar.data && similar.data.length > 0 && (
        <p className="mt-2 text-[11px] text-muted">
          {t('users.similarFooter', { total: similar.data.length })}
        </p>
      )}

      {modalUser !== null && (
        <UserModal
          user={modalUser === 'new' ? null : modalUser}
          onClose={() => setModalUser(null)}
          onSave={handleSave}
        />
      )}
    </div>
  );
}
