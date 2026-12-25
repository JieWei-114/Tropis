import { fileURLToPath } from 'node:url';

// The Content-Security-Policy is the page's own: lib/csp.mjs.
const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  {
    key: 'Permissions-Policy',
    value: 'geolocation=(), microphone=(), camera=()',
  },
  // Ignored by browsers over plain http, so harmless in local runs.
  {
    key: 'Strict-Transport-Security',
    value: 'max-age=31536000; includeSubDomains',
  },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Remembers what did not change, so components need no useMemo or useCallback.
  experimental: { reactCompiler: true },
  // A self-contained Node server for a small image: some pages are rendered
  // per request, so there is a server (docs/web-quality.md).
  output: 'standalone',
  poweredByHeader: false,
  cacheHandler: fileURLToPath(new URL('./cache-handler.mjs', import.meta.url)),
  // The handler above is the cache; Next's own in front of it would keep the
  // pages twice.
  cacheMaxMemorySize: 0,
  // Workspace packages come as TypeScript source (tsconfig `paths` for shared).
  transpilePackages: ['@tropis/sdk', '@tropis/shared'],
  // Pictures are made at the size they are shown, so no optimiser runs here.
  images: { unoptimized: true },
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};

export default nextConfig;
