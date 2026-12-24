/**
 * The page an OAuth sign-in was started from. The provider sends the visitor
 * back to one fixed address, so where they wanted to go waits in this tab.
 */
const KEY = 'signin_return';

export function rememberPage(): void {
  try {
    const { pathname, search } = window.location;
    // `//host` would name another site.
    sessionStorage.setItem(KEY, pathname.replace(/^\/+/, '/') + search);
  } catch {
    // Storage is blocked: the sign-in ends on the start page.
  }
}

/** The page to go on with, asked once. */
export function takePage(): string {
  try {
    const page = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    return page ?? '/';
  } catch {
    return '/';
  }
}
