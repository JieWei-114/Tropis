/**
 * Every page of the site, each in every language. middleware.ts answers 404
 * to any other address, and the sitemap lists these; the test in
 * app/__tests__/pages.test.tsx fails when a page is missing here.
 */
export const PAGES = [
  { path: '/', cached: true, changeFrequency: 'weekly', priority: 1 },
  { path: '/pricing', cached: true, changeFrequency: 'monthly', priority: 0.8 },
  {
    path: '/changelog',
    cached: true,
    changeFrequency: 'weekly',
    priority: 0.6,
  },
  {
    path: '/status',
    // Rendered for each visit, so its scripts carry a nonce (lib/csp.mjs).
    cached: false,
    changeFrequency: 'always',
    priority: 0.3,
  },
] as const;
