import type { ReactNode } from 'react';
import { useCan, type Permission } from './tanstack/usePermissions';

/** Shows its children to those who may; `<Can perm="user:create">…</Can>`. */
export function Can({
  perm,
  children,
}: {
  perm: Permission;
  children: ReactNode;
}) {
  return useCan(perm) ? children : null;
}
