import type { Metadata } from 'next';
import { ReleaseList } from '@/features/changelog';
import { PollForm } from '@/features/poll';
import { messagesFor } from '@/lib/messages';
import { localeOf, pageMetadata, type LocaleParams } from '@/lib/page';

// Kept, and rendered again behind the scenes once it is ten minutes old (ISR):
// visitors never wait for GitHub, and GitHub, which allows 60 questions an
// hour, is asked at most six times by each pod and language.
export const dynamic = 'force-static';
export const revalidate = 600;

export async function generateMetadata({
  params,
}: LocaleParams): Promise<Metadata> {
  const locale = await localeOf(params);
  const { metaTitle, metaDescription } = messagesFor(locale).changelog;
  return pageMetadata(locale, '/changelog', metaTitle, metaDescription);
}

export default async function ChangelogPage({ params }: LocaleParams) {
  const locale = await localeOf(params);
  const { changelog, poll } = messagesFor(locale);
  return (
    <section className="page">
      <h1>{changelog.title}</h1>
      <p className="intro">{changelog.intro}</p>
      <ReleaseList locale={locale} texts={changelog} />
      <section className="panel ask">
        <h2>{poll.title}</h2>
        <p>{poll.intro}</p>
        <PollForm texts={poll} />
      </section>
    </section>
  );
}
