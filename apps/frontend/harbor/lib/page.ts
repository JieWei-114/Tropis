import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import {
  isLocale,
  LANGUAGE_TAG,
  LOCALES,
  localePath,
  type Locale,
} from './locale';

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
    title,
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
      siteName: 'Tropis',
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
