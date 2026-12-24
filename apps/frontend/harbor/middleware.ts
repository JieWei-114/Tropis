import { NextResponse, type NextRequest } from 'next/server';
import { contentSecurityPolicy } from '@/lib/csp.mjs';
import { DEFAULT_LOCALE, isLocale } from '@/lib/locale';
import { PAGES } from '@/lib/pages';

/** Finds the page of the language, and gives a page rendered per request its nonce. */
export function middleware(request: NextRequest) {
  const url = request.nextUrl.clone();
  const [, first] = url.pathname.split('/');

  if (first === DEFAULT_LOCALE) {
    // One address for each page: /en/pricing is /pricing.
    url.pathname = url.pathname.slice(DEFAULT_LOCALE.length + 1) || '/';
    return NextResponse.redirect(url, 308);
  }

  let path = url.pathname;
  if (isLocale(first)) {
    path = path.slice(first.length + 1) || '/';
  } else {
    url.pathname = `/${DEFAULT_LOCALE}${path === '/' ? '' : path}`;
  }

  const headers = new Headers(request.headers);
  // Next would take a nonce from a header the visitor made up into the page.
  headers.delete('content-security-policy');
  headers.delete('content-security-policy-report-only');

  const page = PAGES.find((known) => known.path === path);
  // A kept page names its scripts itself (cache-handler.mjs). A form sent
  // without JavaScript is answered with a page made for it, so that has a nonce.
  if (page?.cached && ['GET', 'HEAD'].includes(request.method)) {
    return NextResponse.rewrite(url, { request: { headers } });
  }

  const policy = contentSecurityPolicy([
    `'nonce-${btoa(crypto.randomUUID())}'`,
  ]);
  // Next reads the nonce here and puts it on its scripts.
  headers.set('content-security-policy', policy);

  const response = NextResponse.rewrite(url, {
    request: { headers },
    status: page ? 200 : 404,
  });
  response.headers.set('content-security-policy', policy);
  return response;
}

export const config = {
  // Everything but /api, Next's own files and the files the site has, by name:
  // an address that only looks like a file (/wp-login.php) gets our 404 page.
  // __tests__/middleware.test.ts fails when a file in public/ is missing here.
  matcher: [
    '/((?!api/|_next/|product/[^/]+\\.webp$|og-default\\.png$|favicon\\.ico$|icon\\.svg$|apple-icon\\.png$|robots\\.txt$|sitemap\\.xml$).*)',
  ],
};
