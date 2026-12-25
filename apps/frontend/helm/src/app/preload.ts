import { queryClient } from '../state/tanstack/queryClient';
import { meQuery, type Permission } from '../state/tanstack/usePermissions';
import { useAuthStore } from '../state/zustand/authStore';

/** Each page is a chunk of its own, with the reads it starts with. */
export const pages = {
  '/analytics': () => import('../pages/analytics.route'),
  '/events': () => import('../pages/events.route'),
  '/users': () => import('../pages/users.route'),
  '/points': () => import('../pages/points.route'),
  '/operations': () => import('../pages/operations.route'),
  '/stack': () => import('../pages/stack.route'),
};
export type PagePath = keyof typeof pages;

/**
 * What the reads of a page need: any one of these. The system page says
 * something to anyone.
 */
const NEEDS: Record<PagePath, readonly Permission[]> = {
  '/analytics': ['analytics:read'],
  '/events': ['analytics:read'],
  '/users': ['user:list'],
  '/points': ['points:read'],
  '/operations': ['ops:list', 'audit:list'],
  '/stack': [],
};

/**
 * Whether a page has anything to show to someone with these permissions; yes
 * while they are not known. It only decides what the console offers: the
 * server checks every call.
 */
export function mayOpen(
  path: PagePath,
  permissions: readonly string[] | undefined,
): boolean {
  const needed = NEEDS[path];
  return (
    needed.length === 0 ||
    !permissions ||
    needed.some((permission) => permissions.includes(permission))
  );
}

/** Where someone starts: the overview, unless it is closed to them. */
export const homeOf = (permissions: readonly string[] | undefined): PagePath =>
  mayOpen('/analytics', permissions) ? '/analytics' : '/stack';

/** What the signed-in user may do, as far as it is known by now. */
export const knownPermissions = () =>
  queryClient.getQueryData(meQuery.queryKey)?.permissions;

/**
 * Loads a page and its data ahead of showing it: when a link to it is
 * pointed at, and while the router goes there. Code and data load side by
 * side this way, where a page that asks once it is mounted waits for one,
 * then the other. Only for someone signed in who may see it: nobody else is
 * shown the page.
 *
 * A failure is the page's own to show, when it is opened.
 */
export function preload(path: string): void {
  if (!useAuthStore.getState().authed || !(path in pages)) return;
  if (!mayOpen(path as PagePath, knownPermissions())) return;
  pages[path as PagePath]()
    .then((page) => page.prefetch())
    .catch(() => undefined);
}
