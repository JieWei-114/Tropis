import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import {
  isLocale,
  LANGUAGE_TAG,
  LOCALES,
  localePath,
  type Locale,
} from './locale';
import { SITE_NAME } from './site';

export interface LocaleParams {
  params: Promise<{ locale: string }>;
}

/** The language of the page being rendered. */
export async function localeOf(
  params: LocaleParams['params'],
): Promise<Locale> {
  const { locale } = await params;
  return isLocale(locale) ? locale : notFound();
}

/** What a search engine is told about a page, and where its other language is. */
export function pageMetadata(
  locale: Locale,
  path: string,
  title: string,
  description: string,
): Metadata {
  return {
    // The layout's template adds the name to every page but the one beside it.
    title: path === '/' ? { absolute: `${title} · ${SITE_NAME}` } : title,
    description,
    alternates: {
      canonical: localePath(locale, path),
      languages: {
        ...Object.fromEntries(
          LOCALES.map((l) => [LANGUAGE_TAG[l], localePath(l, path)]),
        ),
        'x-default': path,
      },
    },
    openGraph: {
      type: 'website',
      siteName: SITE_NAME,
      title,
      description,
      url: localePath(locale, path),
      images: ['/og-default.png'],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: ['/og-default.png'],
    },
  };
}
