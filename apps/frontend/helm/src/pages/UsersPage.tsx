import { Suspense, useState, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { QueryPanel, QueryState, SkeletonRows } from '../features/errors';
import { Seo } from '../features/seo';
import { errorMessage, parseApiError } from '../lib/error';
import {
  SimilarityMap,
  UserTable,
  UserModal,
  useCreateUser,
  useDeleteUser,
  useReplaceUser,
  useSetUserRoles,
  useSimilarUsers,
  useUploadAvatar,
  useUsers,
  useUserPoints,
  useUserSearch,
  useUserView,
  type Role,
} from '../features/users';
import { useOnboardingWorkflows } from '../features/workflows';
import { Can } from '../state/Can';
import { useCan } from '../state/tanstack/usePermissions';
import type { User, CreateUserPayload, ReplaceUserPayload } from '../lib/api';

const mapSkeleton = (
  <div className="h-105 animate-pulse rounded-lg bg-raised" />
);

export function UsersPage() {
  const { t } = useTranslation();
  // ── UI state (local — not server data) ────────────────────────────
  const [modalUser, setModalUser] = useState<User | null | 'new'>(null);
  const [lastAction, setLastAction] = useState('');
  const view = useUserView();
  const { q, similarTo } = view;
  const [avatarUrls, setAvatarUrls] = useState<Record<string, string>>({});
  const [avatarUser, setAvatarUser] = useState<User | null>(null);
  const [actionError, setActionError] = useState('');
  const onboarding = useOnboardingWorkflows();
  const canManageRoles = useCan('user:manage_roles');
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ── Server state — TanStack Query ────────────────────────────────
  const directory = useUsers();
  const allUsers = directory.data?.pages.flatMap((p) => p.users) ?? [];
  const totalUsers = directory.data?.pages[0]?.totalSize ?? 0;
  const search = useUserSearch(q);
  const similar = useSimilarUsers(similarTo);
  const points = useUserPoints(view.mapOpen);

  const createMutation = useCreateUser();
  const replaceMutation = useReplaceUser();
  const deleteMutation = useDeleteUser();
  const uploadAvatarMutation = useUploadAvatar();
  const setRoles = useSetUserRoles();

  // The one list on screen, with its own loading and error: a search that
  // failed must not read as "no users found".
  const shown = similarTo
    ? similar
    : q
      ? search
      : { ...directory, data: directory.data && allUsers };

  // ── Handlers ──────────────────────────────────────────────────────

  const handleFindSimilar = (user: { id: string; name: string }) => {
    view.showSimilarTo(user.id);
    setLastAction(t('users.actions.showingSimilarTo', { name: user.name }));
  };

  const handleClearSimilar = () => {
    view.showDirectory();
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
    <div className="mx-auto flex w-full max-w-360 flex-col gap-5 px-8 py-8 max-md:px-4">
      <Seo title={t('users.title')} noindex />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-heading">{t('users.title')}</h1>
          <p className="mt-0.75 text-xs text-muted">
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
          <Can perm="user:create">
            <Button onClick={() => setModalUser('new')}>
              {t('users.newUser')}
            </Button>
          </Can>
        </div>
      </div>

      {/* ── Search bar ── */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-65 flex-1 items-center gap-2 rounded-lg border border-border bg-card px-3 py-1.5">
          <input
            aria-label={t('users.searchPlaceholder')}
            className="flex-1 border-none bg-transparent text-ui text-foreground outline-none placeholder:text-faint"
            placeholder={t('users.searchPlaceholder')}
            value={view.text}
            onChange={(e) => view.search(e.target.value)}
          />
          {q && search.isFetching && (
            <span className="text-xs text-primary-soft">…</span>
          )}
        </div>
        <Button
          variant="outline"
          aria-expanded={view.mapOpen}
          onClick={view.toggleMap}
        >
          {view.mapOpen ? t('users.map.close') : t('users.map.open')}
        </Button>
        {similarTo && (
          <span className="rounded-md border border-primary/25 bg-primary/10 px-2.5 py-1 text-xs text-primary-soft">
            {t('users.showingSimilar')}
            <Button
              variant="link"
              size="none"
              className="px-1 text-xs text-primary-soft"
              onClick={handleClearSimilar}
            >
              {' '}
              {t('users.clearSimilar')}
            </Button>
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

      {view.mapOpen && !forbidden && (
        <QueryPanel
          name="chart.similarity"
          title={t('users.map.title')}
          query={points}
          skeleton={mapSkeleton}
          isEmpty={(all) => all.length === 0}
          empty={t('users.map.empty')}
        >
          {(all) => (
            <Suspense fallback={mapSkeleton}>
              <SimilarityMap
                points={all}
                chosen={similarTo}
                near={similar.data?.map((u) => u.id)}
                onChoose={handleFindSimilar}
              />
            </Suspense>
          )}
        </QueryPanel>
      )}

      {!forbidden && (
        <QueryState query={shown} skeleton={<SkeletonRows rows={8} />}>
          {(users) => (
            <UserTable
              users={users}
              avatarUrls={avatarUrls}
              onboardingByUser={onboarding.byUser}
              canManageRoles={canManageRoles}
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
      {!similarTo && !q && totalUsers > 0 && (
        <div className="flex items-center justify-between gap-3 text-xs text-muted">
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

      {similarTo && similar.data && similar.data.length > 0 && (
        <p className="mt-2 text-micro text-muted">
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
