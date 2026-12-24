import type { Metadata } from 'next';
import { SITE_NAME, SITE_DESCRIPTION, siteUrl } from '@/lib/site';
import '@tropis/design-tokens/tokens.css';
import '@tropis/design-tokens/system-dark.css';
import './globals.css';

// Default SEO for every page. Individual pages override title/description via
// their own `metadata` export or generateMetadata(). Next injects these into
// server-rendered HTML — so crawlers and social scrapers see real tags (the
// whole reason the public site is Next.js/SSR and not the helm SPA).
export const generateMetadata = (): Metadata => ({
  // Pages give their canonical as a path; this makes it absolute.
  metadataBase: new URL(siteUrl()),
  title: {
    default: SITE_NAME,
    template: `%s · ${SITE_NAME}`,
  },
  description: SITE_DESCRIPTION,
  openGraph: {
    type: 'website',
    siteName: SITE_NAME,
    title: SITE_NAME,
    description: SITE_DESCRIPTION,
    url: siteUrl(),
    images: ['/og-default.png'],
  },
  twitter: {
    card: 'summary_large_image',
    title: SITE_NAME,
    description: SITE_DESCRIPTION,
    images: ['/og-default.png'],
  },
});

// Per request, for the URLs of the environment (lib/site.ts).
export const dynamic = 'force-dynamic';

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
