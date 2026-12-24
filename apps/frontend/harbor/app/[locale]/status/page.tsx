import type { Metadata } from 'next';
import { LiveAnswers, StatusList } from '@/features/status';
import { messagesFor } from '@/lib/messages';
import { localeOf, pageMetadata, type LocaleParams } from '@/lib/page';
import { backendUrl } from '@/lib/site';

// Rendered for each visit: it says how things are at that moment.
export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: LocaleParams): Promise<Metadata> {
  const locale = await localeOf(params);
  const { metaTitle, metaDescription } = messagesFor(locale).status;
  return pageMetadata(locale, '/status', metaTitle, metaDescription);
}

export default async function StatusPage({ params }: LocaleParams) {
  const { status } = messagesFor(await localeOf(params));
  return (
    <section className="page">
      <h1>{status.title}</h1>
      <p className="intro">{status.intro}</p>
      <StatusList texts={status} />
      {backendUrl() ? (
        <section className="panel ask">
          <h2>{status.liveTitle}</h2>
          <p>{status.liveIntro}</p>
          <LiveAnswers texts={status.live} />
        </section>
      ) : (
        <p className="intro">{status.absentNote}</p>
      )}
    </section>
  );
}
