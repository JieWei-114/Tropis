import type { MetadataRoute } from 'next';
import { LANGUAGE_TAG, LOCALES, localePath } from '@/lib/locale';
import { PAGES } from '@/lib/pages';
import { siteUrl } from '@/lib/site';

export const dynamic = 'force-dynamic'; // SITE_URL of the environment

/** Served at /sitemap.xml: each page in each language, with its translations. */
export default function sitemap(): MetadataRoute.Sitemap {
  const urlOf = (locale: (typeof LOCALES)[number], path: string) =>
    new URL(localePath(locale, path), siteUrl()).href;
  return PAGES.flatMap(({ path, changeFrequency, priority }) =>
    LOCALES.map((locale) => ({
      url: urlOf(locale, path),
      changeFrequency,
      priority,
      alternates: {
        languages: Object.fromEntries(
          LOCALES.map((l) => [LANGUAGE_TAG[l], urlOf(l, path)]),
        ),
      },
    })),
  );
}
