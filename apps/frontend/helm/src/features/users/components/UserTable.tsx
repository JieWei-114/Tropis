import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { User } from '../../../lib/api';
import { ROLES } from '../useUserRoles';
import { ConfirmButton } from '../../../components/ConfirmButton';
import { useAuthStore } from '../../../state/zustand/authStore';
import { usePresenceStore } from '../../../state/zustand/presenceStore';
import { isPendingUser } from '../../../state/tanstack/useUsersQuery';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

interface Props {
  users: User[];
  avatarUrls?: Record<string, string>;
  onboardingByUser?: Map<string, { status: string }>;
  canManageRoles?: boolean;
  /** True while a role change is in flight — prevents racing updates. */
  roleUpdating?: boolean;
  onChangeRole?: (user: User, role: string) => void;
  onEdit: (user: User) => void;
  onDelete: (user: User) => void;
  /** The user whose delete is running: its button stays disabled. */
  deletingId?: string;
  onFindSimilar?: (user: User) => void;
  onUploadAvatar?: (user: User) => void;
}

export function UserTable({
  users,
  avatarUrls = {},
  onboardingByUser,
  canManageRoles = false,
  roleUpdating = false,
  onChangeRole,
  onEdit,
  onDelete,
  deletingId,
  onFindSimilar,
  onUploadAvatar,
}: Props) {
  const { t } = useTranslation();
  // A role picked in a row waits here until it is confirmed: the change
  // replaces every role the user has, so it is never applied on select.
  const [proposed, setProposed] = useState<{
    userId: string;
    role: string;
  } | null>(null);
  const me = useAuthStore((s) => s.userId);
  const online = usePresenceStore((s) => s.online);

  if (users.length === 0) {
    return (
      <p className="py-6 text-center text-[13px] text-muted">
        {t('users.noUsers')}
      </p>
    );
  }

  return (
    <Table className="max-md:min-w-[560px]">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          {(
            [
              'avatar',
              'name',
              'email',
              'age',
              'status',
              'logins',
              'role',
              'onboarding',
              'actions',
            ] as const
          ).map((h) => (
            <TableHead key={h}>{t(`users.table.${h}`)}</TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {users.map((u) => {
          // A row still being created has no real id: nothing can act on it.
          const pending = isPendingUser(u);
          const presence = online?.get(u.id);
          return (
            <TableRow
              key={u.id}
              aria-busy={pending || undefined}
              className={pending ? 'opacity-60' : undefined}
            >
              <TableCell>
                {avatarUrls[u.id] ? (
                  <button
                    type="button"
                    className="cursor-pointer rounded-full border-none bg-transparent p-0"
                    disabled={pending}
                    onClick={() => onUploadAvatar?.(u)}
                    title={t('users.table.changeAvatarTitle')}
                    aria-label={t('users.table.changeAvatarTitle')}
                  >
                    {/* Image convention: lazy + explicit dimensions + alt */}
                    <img
                      src={avatarUrls[u.id]}
                      alt={t('users.table.avatarAlt', { name: u.name })}
                      loading="lazy"
                      width={32}
                      height={32}
                      className="h-8 w-8 rounded-full border-2 border-primary object-cover"
                    />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border-2 border-dashed border-faint bg-raised text-[13px] font-bold text-muted transition-colors hover:border-primary hover:text-primary-soft"
                    disabled={pending}
                    onClick={() => onUploadAvatar?.(u)}
                    title={t('users.table.uploadAvatarTitle')}
                    aria-label={t('users.table.uploadAvatarTitle')}
                  >
                    {u.name.charAt(0).toUpperCase()}
                  </button>
                )}
              </TableCell>
              <TableCell>
                <span className="inline-flex items-center gap-1.5">
                  {u.name}
                  {presence && (
                    <span
                      role="img"
                      title={t(`users.presence.${presence}`)}
                      aria-label={t(`users.presence.${presence}`)}
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        presence === 'active' ? 'bg-success' : 'bg-faint'
                      }`}
                    />
                  )}
                </span>
              </TableCell>
              <TableCell className="font-mono text-xs text-primary-soft">
                {u.email}
              </TableCell>
              <TableCell>{u.age ?? '—'}</TableCell>
              <TableCell>
                <Badge
                  variant={u.status === 'active' ? 'success' : 'muted'}
                  className="uppercase"
                >
                  {u.status}
                </Badge>
              </TableCell>
              <TableCell>{u.loginCount}</TableCell>
              <TableCell>
                {(() => {
                  // None on a row still being created: "no data", never a
                  // role the user might not have.
                  const { roles } = u;
                  const role = roles[0] ?? '';
                  // A single-select cannot show several roles, nor one it
                  // does not offer (operator), and setting a role REPLACES
                  // them all — so show, never silently collapse.
                  const offered = (ROLES as readonly string[]).includes(role);
                  if (roles.length > 1 || (role && !offered))
                    return (
                      <span className="text-xs text-body">
                        {roles.join(', ')}
                      </span>
                    );
                  if (!canManageRoles)
                    return role ? (
                      <Badge variant={role === 'admin' ? 'success' : 'muted'}>
                        {role}
                      </Badge>
                    ) : (
                      <span className="text-xs text-faint">—</span>
                    );
                  return (
                    <select
                      // Empty value when the role is unknown, so picking ANY role
                      // fires a change event; a preselected option cannot be
                      // assigned by choosing it.
                      value={proposed?.userId === u.id ? proposed.role : role}
                      disabled={pending || roleUpdating}
                      onChange={(e) =>
                        setProposed({ userId: u.id, role: e.target.value })
                      }
                      className="cursor-pointer rounded-md border border-border bg-input px-2 py-1 text-xs text-body disabled:opacity-50"
                      aria-label={t('users.table.role')}
                    >
                      <option value="" disabled>
                        —
                      </option>
                      {ROLES.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  );
                })()}
              </TableCell>
              <TableCell>
                {(() => {
                  const status = onboardingByUser?.get(u.id)?.status;
                  if (status === 'COMPLETED')
                    return (
                      <Badge variant="success">
                        {t('users.onboarding.sent')}
                      </Badge>
                    );
                  if (status === 'RUNNING')
                    return (
                      <Badge variant="muted">
                        {t('users.onboarding.scheduled')}
                      </Badge>
                    );
                  return <span className="text-xs text-faint">—</span>;
                })()}
              </TableCell>
              <TableCell>
                <div className="flex items-center gap-1.5">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pending}
                    onClick={() => onEdit(u)}
                  >
                    {t('common.edit')}
                  </Button>
                  {onFindSimilar && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={pending}
                      onClick={() => onFindSimilar(u)}
                      title={t('users.table.findSimilarTitle')}
                    >
                      {t('users.table.similar')}
                    </Button>
                  )}
                  <ConfirmButton
                    disabled={pending}
                    pending={deletingId === u.id}
                    onConfirm={() => onDelete(u)}
                  >
                    {t('common.delete')}
                  </ConfirmButton>
                </div>
                {proposed?.userId === u.id && (
                  <div
                    role="alert"
                    className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-body"
                  >
                    <span>
                      {u.id === me &&
                      u.roles.includes('admin') &&
                      proposed.role !== 'admin'
                        ? t('users.roleSelfDemote', { role: proposed.role })
                        : t('users.roleConfirm', {
                            name: u.name,
                            role: proposed.role,
                          })}
                    </span>
                    <Button
                      variant="destructive"
                      size="sm"
                      disabled={roleUpdating}
                      onClick={() => {
                        onChangeRole?.(u, proposed.role);
                        setProposed(null);
                      }}
                    >
                      {t('common.confirm')}
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setProposed(null)}
                    >
                      {t('common.cancel')}
                    </Button>
                  </div>
                )}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
