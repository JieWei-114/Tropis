import { useAuthStore } from '../state/zustand/authStore';

/** Each page is a chunk of its own, with the reads it starts with. */
export const pages = {
  '/analytics': () => import('../pages/analytics.route'),
  '/events': () => import('../pages/events.route'),
  '/users': () => import('../pages/users.route'),
  '/points': () => import('../pages/points.route'),
  '/stack': () => import('../pages/stack.route'),
};
export type PagePath = keyof typeof pages;

/**
 * Loads a page and its data ahead of showing it: when a link to it is
 * pointed at, and while the router goes there. Code and data load side by
 * side this way, where a page that asks once it is mounted waits for one,
 * then the other. Only for someone signed in: nobody else sees a page.
 *
 * A failure is the page's own to show, when it is opened.
 */
export function preload(path: string): void {
  if (!useAuthStore.getState().authed || !(path in pages)) return;
  pages[path as PagePath]()
    .then((page) => page.prefetch())
    .catch(() => undefined);
}
