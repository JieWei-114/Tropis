import { Suspense, useState, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Page } from '../components/Page';
import { QueryPanel, QueryState, SkeletonRows } from '../features/errors';
import { Seo } from '../features/seo';
import {
  Invitations,
  InvitedList,
  SimilarityMap,
  UserTable,
  UserModal,
  useCreateUser,
  useDeleteUser,
  useInvitationChain,
  useInvited,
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
import { useOnboarding } from '../features/onboarding';
import { Can } from '../state/Can';
import { useToastStore } from '../state/zustand/toastStore';
import { typing } from '../lib/useDraft';
import { useCan, useSwitchedOff } from '../state/tanstack/usePermissions';
import { useAuthStore } from '../state/zustand/authStore';
import type { User, CreateUserPayload, ReplaceUserPayload } from '../lib/api';

const mapSkeleton = (
  <div className="h-105 animate-pulse rounded-lg bg-raised" />
);

type ChooseUser = (userId: string) => void;

function InvitationsPanel(props: { userId: string; onChoose: ChooseUser }) {
  const { t } = useTranslation();
  const chain = useInvitationChain(props.userId);
  return (
    <QueryPanel
      name="users.invitations"
      title={t('users.invitations.title')}
      query={chain}
    >
      {(c) => (
        <Suspense fallback={<SkeletonRows />}>
          <Invitations
            chain={c}
            invited={
              c.member && (
                <Invited userId={c.member.userId} onChoose={props.onChoose} />
              )
            }
            onChoose={props.onChoose}
          />
        </Suspense>
      )}
    </QueryPanel>
  );
}

function Invited(props: { userId: string; onChoose: ChooseUser }) {
  const { t } = useTranslation();
  const query = useInvited(props.userId);
  return (
    <>
      <QueryState
        query={{ ...query, data: query.data?.pages.flatMap((p) => p.members) }}
        skeleton={<SkeletonRows rows={3} />}
      >
        {(people) =>
          people.length > 0 ? (
            <InvitedList people={people} onChoose={props.onChoose} />
          ) : (
            <p className="text-ui text-muted">{t('users.invitations.none')}</p>
          )
        }
      </QueryState>
      {query.hasNextPage && !query.isFetchNextPageError && (
        <Button
          variant="outline"
          size="sm"
          className="mt-2"
          busy={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {query.isFetchingNextPage ? t('common.loading') : t('users.loadMore')}
        </Button>
      )}
    </>
  );
}

export function UsersPage() {
  const { t } = useTranslation();
  // ── UI state (local — not server data) ────────────────────────────
  const [modalUser, setModalUser] = useState<User | null | 'new'>(null);
  const [similarUser, setSimilarUser] = useState({ id: '', name: '' });
  const push = useToastStore((s) => s.push);
  const view = useUserView();
  const { q, similarTo } = view;
  const [avatarUser, setAvatarUser] = useState<User | null>(null);
  const onboarding = useOnboarding();
  const canManageRoles = useCan('user:manage_roles');
  const canSeeInvitations = useCan('membership:read');
  const me = useAuthStore((s) => s.userId);
  const similarOff = useSwitchedOff('similar-users');
  const mapOpen = view.mapOpen && !similarOff;
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ── Server state — TanStack Query ────────────────────────────────
  const directory = useUsers();
  const allUsers = directory.data?.pages.flatMap((p) => p.users) ?? [];
  const totalUsers = directory.data?.pages[0]?.totalSize ?? 0;
  const search = useUserSearch(q);
  const similar = useSimilarUsers(similarTo);
  const points = useUserPoints(mapOpen);

  const createMutation = useCreateUser();
  const replaceMutation = useReplaceUser();
  const deleteMutation = useDeleteUser();
  const uploadAvatarMutation = useUploadAvatar();
  const setRoles = useSetUserRoles();

  // The one list on screen, with its own loading and error: a search that
  // failed must not read as "no users found". Until a search has its first
  // answer, the directory stays: a list that blinks away with every pause in
  // the typing is harder to follow than one that is a moment old.
  const searching = q !== '' && search.isFetching;
  const everyone = { ...directory, data: directory.data && allUsers };
  const shown = similarTo
    ? similar
    : q && (search.data || search.error)
      ? search
      : everyone;

  // ── Handlers ──────────────────────────────────────────────────────

  const handleFindSimilar = (user: { id: string; name: string }) => {
    view.showSimilarTo(user.id);
    setSimilarUser(user);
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
    uploadAvatarMutation.mutate({ userId: user.id, file });
  };

  // A failed save rejects, so the modal stays open with what was typed and
  // shows the error in the form; the modal closes itself on success.
  const handleSave = async (
    data: CreateUserPayload | ReplaceUserPayload,
    method: 'POST' | 'PUT',
  ) => {
    if (method === 'POST') {
      await createMutation.mutateAsync(data as CreateUserPayload);
    } else {
      const editingUser = modalUser as User;
      await replaceMutation.mutateAsync({
        id: editingUser.id,
        data: data as ReplaceUserPayload,
      });
    }
  };

  return (
    <Page
      title={t('users.title')}
      intro={t('users.intro')}
      actions={
        <Can perm="user:create">
          <Button onClick={() => setModalUser('new')}>
            {t('users.newUser')}
          </Button>
        </Can>
      }
    >
      <Seo title={t('users.title')} noindex />

      <div className="flex flex-col gap-5">
        {/* ── Find ── */}
        <div className="flex flex-wrap items-center gap-3">
          <Input
            type="search"
            className="w-96 max-md:w-full"
            aria-label={t('users.searchPlaceholder')}
            placeholder={t('users.searchPlaceholder')}
            value={view.text}
            maxLength={200}
            {...typing((text, composing) => view.search(text, composing))}
          />
          {!similarOff && (
            <Button
              variant="outline"
              aria-expanded={mapOpen}
              onClick={view.toggleMap}
            >
              {mapOpen ? t('users.map.close') : t('users.map.open')}
            </Button>
          )}
          {/* Starts with one's own; the table and the names in it lead on. */}
          {canSeeInvitations && me && (
            <Button
              variant="outline"
              aria-expanded={view.invitationsOf !== null}
              onClick={() =>
                view.invitationsOf
                  ? view.hideInvitations()
                  : view.showInvitationsOf(me)
              }
            >
              {view.invitationsOf
                ? t('users.invitations.close')
                : t('users.invitations.open')}
            </Button>
          )}
          {similarTo && (
            <>
              {/* Not after a reload, or Back to someone else's. */}
              {similarUser.id === similarTo && (
                <span
                  role="status"
                  className="min-w-0 text-ui wrap-anywhere text-body"
                >
                  {t('users.actions.showingSimilarTo', {
                    name: similarUser.name,
                  })}
                </span>
              )}
              <Button variant="outline" onClick={view.showDirectory}>
                {t('users.clearSimilar')}
              </Button>
            </>
          )}
        </div>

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

        {canSeeInvitations && view.invitationsOf && (
          <InvitationsPanel
            userId={view.invitationsOf}
            onChoose={view.showInvitationsOf}
          />
        )}

        {mapOpen && (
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
                  onChoose={(user) => {
                    view.showSimilarTo(user.id, true);
                    setSimilarUser(user);
                  }}
                />
              </Suspense>
            )}
          </QueryPanel>
        )}

        <div
          aria-busy={searching || undefined}
          className={`transition-opacity ${searching ? 'opacity-60' : ''}`}
        >
          <QueryState query={shown} skeleton={<SkeletonRows rows={8} />}>
            {(users) => (
              <UserTable
                users={users}
                empty={similarTo ? t('users.noSimilar') : undefined}
                onboardingByUser={onboarding.byUser}
                canManageRoles={canManageRoles}
                roleUpdating={setRoles.isPending}
                onChangeRole={(u, role) => {
                  setRoles.mutate(
                    { id: u.id, roles: [role as Role] },
                    {
                      onSuccess: () =>
                        push({
                          type: 'success',
                          title: t('users.actions.roleChanged', {
                            name: u.name,
                            role: t(`users.roles.${role}`),
                          }),
                        }),
                    },
                  );
                }}
                onEdit={(u) => setModalUser(u)}
                onDelete={(u) => deleteMutation.mutate(u.id)}
                deletingId={
                  deleteMutation.isPending
                    ? deleteMutation.variables
                    : undefined
                }
                onFindSimilar={similarOff ? undefined : handleFindSimilar}
                onShowInvitations={
                  canSeeInvitations
                    ? (u) => view.showInvitationsOf(u.id)
                    : undefined
                }
                onUploadAvatar={handleAvatarClick}
              />
            )}
          </QueryState>
        </div>

        {/* Paging belongs to the directory, not to search or similar results. */}
        {!similarTo && !q && totalUsers > 0 && (
          <div className="flex items-center justify-between gap-3 text-xs text-muted">
            <span>
              {t('users.showingCount', {
                shown: allUsers.length,
                total: totalUsers,
              })}
            </span>
            {/* After a failure the retry above asks for it. */}
            {directory.hasNextPage && !directory.isFetchNextPageError && (
              <Button
                variant="outline"
                size="sm"
                busy={directory.isFetchingNextPage}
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
          <p className="text-xs text-muted">
            {t('users.similarFooter', { count: similar.data.length })}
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
    </Page>
  );
}
