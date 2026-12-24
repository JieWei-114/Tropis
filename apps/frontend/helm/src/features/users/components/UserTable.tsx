import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import { useWindowVirtualizer } from '@tanstack/react-virtual';
import { useTranslation } from 'react-i18next';
import type { User } from '../../../lib/api';
import { ROLES } from '../roles';
import { ConfirmButton } from '../../../components/ConfirmButton';
import { useAuthStore } from '../../../state/zustand/authStore';
import { usePresenceStore } from '../../../state/zustand/presenceStore';
import { isPendingUser } from '../api/mutations';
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

/** Below this a table is drawn whole, and the browser's search finds it all. */
const VIRTUAL_FROM = 60;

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
  // The virtualizer changes in place; see components/VirtualRows.tsx.
  'use no memo';
  const { t } = useTranslation();
  const roleName = (role: string) =>
    t(`users.roles.${role}`, { defaultValue: role });
  // A role picked in a row waits here until it is confirmed: the change
  // replaces every role the user has, so it is never applied on select.
  const [proposed, setProposed] = useState<{
    userId: string;
    role: string;
  } | null>(null);
  const me = useAuthStore((s) => s.userId);
  const online = usePresenceStore((s) => s.online);

  const body = useRef<HTMLTableSectionElement>(null);
  const [top, setTop] = useState(0);
  // What is above the table moves it (the map, a banner), so its place is
  // read after every render; it only renders again when that has changed.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const at = body.current?.getBoundingClientRect().top;
    if (at === undefined) return;
    const next = Math.round(at + window.scrollY);
    if (next !== top) setTop(next);
  });
  const rows = useWindowVirtualizer({
    enabled: users.length >= VIRTUAL_FROM,
    count: users.length,
    // Each row is measured once drawn; far from this guess, the page would
    // jump while it scrolls. On a phone a row is a card.
    estimateSize: () => (window.innerWidth < 768 ? 176 : 64),
    overscan: 8,
    scrollMargin: top,
    getItemKey: (i) => users[i].id,
    // Known before the first render: at no height it has no row to name, and
    // the table would draw every one of them once.
    initialRect: { width: window.innerWidth, height: window.innerHeight },
  });
  const drawn = rows.getVirtualItems();
  const virtual = users.length >= VIRTUAL_FROM && drawn.length > 0;
  const visible = virtual ? drawn.map((item) => item.index) : users.keys();
  const above = virtual ? drawn[0].start - top : 0;
  const below = virtual ? rows.getTotalSize() + top - drawn.at(-1)!.end : 0;

  if (users.length === 0) {
    return (
      <p className="py-6 text-center text-ui text-muted">
        {t('users.noUsers')}
      </p>
    );
  }

  return (
    // On a phone each row is a card, and the head has no columns to name. A
    // browser drops the table from what it tells a screen reader once its
    // parts are laid out as something else; the roles say it again.
    <Table
      role="table"
      // Without scroll anchoring: rows are swapped for the space they took as
      // the page scrolls, and the browser would follow the ones that left.
      className="[overflow-anchor:none] max-md:block"
      aria-rowcount={virtual ? users.length + 1 : undefined}
    >
      <TableHeader className="max-md:sr-only">
        <TableRow className="hover:bg-transparent">
          {(
            [
              'person',
              'status',
              'role',
              'onboarding',
              'logins',
              'age',
              'actions',
            ] as const
          ).map((h) => (
            <TableHead key={h}>{t(`users.table.${h}`)}</TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody ref={body} role="rowgroup" className="max-md:block">
        <Spacer height={above} />
        {[...visible].map((index) => {
          const u = users[index];
          // A row still being created has no real id: nothing can act on it.
          const pending = isPendingUser(u);
          const presence = online?.get(u.id);
          return (
            <TableRow
              key={u.id}
              ref={virtual ? rows.measureElement : undefined}
              data-index={index}
              aria-rowindex={virtual ? index + 2 : undefined}
              aria-busy={pending || undefined}
              role="row"
              className={`max-md:flex max-md:flex-wrap max-md:items-center max-md:gap-x-4 max-md:gap-y-3 max-md:p-4 ${pending ? 'opacity-60' : ''}`}
            >
              <Cell className="max-md:w-full">
                <div className="flex items-center gap-3">
                  {avatarUrls[u.id] ? (
                    <Button
                      type="button"
                      variant="plain"
                      size="none"
                      className="shrink-0 rounded-full"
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
                        width={36}
                        height={36}
                        className="size-9 rounded-full object-cover"
                      />
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="plain"
                      size="none"
                      className="size-9 shrink-0 rounded-full bg-raised text-ui font-semibold text-muted hover:text-primary-soft"
                      disabled={pending}
                      onClick={() => onUploadAvatar?.(u)}
                      title={t('users.table.uploadAvatarTitle')}
                      aria-label={t('users.table.uploadAvatarTitle')}
                    >
                      {u.name.charAt(0).toUpperCase()}
                    </Button>
                  )}
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 font-medium text-heading">
                      <span className="truncate">{u.name}</span>
                      {presence && (
                        <span
                          role="img"
                          title={t(`users.presence.${presence}`)}
                          aria-label={t(`users.presence.${presence}`)}
                          className={`size-2 shrink-0 rounded-full ${
                            presence === 'active' ? 'bg-success' : 'bg-faint'
                          }`}
                        />
                      )}
                    </p>
                    <p className="truncate text-xs text-muted">{u.email}</p>
                  </div>
                </div>
              </Cell>
              <Cell>
                <Badge variant={u.status === 'active' ? 'success' : 'muted'}>
                  {t(`users.status.${u.status}`)}
                </Badge>
              </Cell>
              <Cell>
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
                        {roles.map(roleName).join(', ')}
                      </span>
                    );
                  if (!canManageRoles)
                    return role ? (
                      <Badge variant={role === 'admin' ? 'success' : 'muted'}>
                        {roleName(role)}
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
                          {roleName(r)}
                        </option>
                      ))}
                    </select>
                  );
                })()}
              </Cell>
              <Cell>
                <span className="mr-1.5 text-muted md:hidden">
                  {t('users.table.onboarding')}
                </span>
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
              </Cell>
              <Cell className="tabular-nums">
                <span className="mr-1.5 text-muted md:hidden">
                  {t('users.table.logins')}
                </span>
                {u.loginCount}
              </Cell>
              <Cell className="tabular-nums">
                <span className="mr-1.5 text-muted md:hidden">
                  {t('users.table.age')}
                </span>
                {u.age ?? '—'}
              </Cell>
              <Cell className="max-md:w-full">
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
                        ? t('users.roleSelfDemote', {
                            role: roleName(proposed.role),
                          })
                        : t('users.roleConfirm', {
                            name: u.name,
                            role: roleName(proposed.role),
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
              </Cell>
            </TableRow>
          );
        })}
        <Spacer height={below} />
      </TableBody>
    </Table>
  );
}

function Cell({ className = '', ...props }: ComponentProps<'td'>) {
  return (
    <TableCell role="cell" className={`max-md:p-0 ${className}`} {...props} />
  );
}

/** Stands for the rows that are not drawn, so the page keeps its height. */
function Spacer({ height }: { height: number }) {
  if (height <= 0) return null;
  return (
    <tr aria-hidden="true" className="max-md:block">
      <td colSpan={7} style={{ height, padding: 0 }} />
    </tr>
  );
}
