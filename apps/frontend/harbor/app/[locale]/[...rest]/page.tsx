import type { Metadata } from 'next';
import { localePath } from '@/lib/locale';
import { messagesFor } from '@/lib/messages';
import { localeOf, type LocaleParams } from '@/lib/page';

// Not kept: anybody can think up any number of addresses.
export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: LocaleParams): Promise<Metadata> {
  const { title } = messagesFor(await localeOf(params)).notFound;
  return { title, robots: { index: false } };
}

/**
 * Every address without a page, in the visitor's language. middleware.ts sets
 * the 404. Next's own notFound() leaves the drawing to the browser, so without
 * JavaScript the page would be empty.
 */
export default async function UnknownPage({ params }: LocaleParams) {
  const locale = await localeOf(params);
  const { notFound } = messagesFor(locale);
  return (
    <section className="page">
      <h1>{notFound.title}</h1>
      <p className="intro">{notFound.body}</p>
      <a className="btn btn-primary" href={localePath(locale, '/')}>
        {notFound.back}
      </a>
    </section>
  );
}
