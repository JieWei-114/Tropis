import type { MetadataRoute } from 'next';
import { siteUrl } from '@/lib/site';

export const dynamic = 'force-dynamic'; // SITE_URL of the environment

// Native Next sitemap — served at /sitemap.xml. List every public URL here as
// you add pages (or generate from a route table / CMS).
export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: `${siteUrl()}/`, changeFrequency: 'weekly', priority: 1 },
    { url: `${siteUrl()}/pricing`, changeFrequency: 'monthly', priority: 0.8 },
  ];
}
