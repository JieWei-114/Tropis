import type { Metadata } from 'next';
import Link from 'next/link';
import { Picture } from '@/components/Picture';
import { localePath } from '@/lib/locale';
import { messagesFor } from '@/lib/messages';
import { localeOf, pageMetadata, type LocaleParams } from '@/lib/page';
import { consoleUrl, SOURCE_URL } from '@/lib/site';

// Rendered once, then the same for everybody.
export const dynamic = 'force-static';

export async function generateMetadata({
  params,
}: LocaleParams): Promise<Metadata> {
  const locale = await localeOf(params);
  const { metaTitle, metaDescription } = messagesFor(locale).home;
  return pageMetadata(locale, '/', metaTitle, metaDescription);
}

const SIZE: Record<string, [number, number]> = {
  minutes: [529, 335],
  pages: [285, 279],
  funnel: [439, 189],
};

export default async function HomePage({ params }: LocaleParams) {
  const locale = await localeOf(params);
  const { home } = messagesFor(locale);
  return (
    <>
      <section className="hero">
        <h1>{home.title}</h1>
        <p className="intro">{home.intro}</p>
        <div className="actions">
          <a className="btn btn-primary" href={consoleUrl()}>
            {home.primary}
          </a>
          <Link className="btn" href={localePath(locale, '/pricing')}>
            {home.secondary}
          </Link>
        </div>
        <Picture
          first
          name={`overview-${locale}`}
          alt={home.screenshot}
          width={1200}
          height={760}
        />
      </section>

      <section className="band">
        <h2>{home.questionsTitle}</h2>
        <div className="questions">
          {home.questions.map(({ picture, title, body, alt }) => {
            const [width, height] = SIZE[picture];
            return (
              <article key={picture}>
                <div>
                  <h3>{title}</h3>
                  <p>{body}</p>
                </div>
                <Picture
                  name={`${picture}-${locale}`}
                  alt={alt}
                  width={width}
                  height={height}
                />
              </article>
            );
          })}
        </div>
      </section>

      <section className="band">
        <h2>{home.stepsTitle}</h2>
        <ol className="steps">
          {home.steps.map(({ title, body }) => (
            <li key={title}>
              <h3>{title}</h3>
              <p>{body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="band">
        <h2>{home.buildTitle}</h2>
        <p className="intro">{home.buildBody}</p>
        <dl className="parts">
          {home.buildItems.map(([job, tools]) => (
            <div key={job}>
              <dt>{job}</dt>
              <dd>{tools}</dd>
            </div>
          ))}
        </dl>
        <p>
          <a href={`${SOURCE_URL}/blob/master/docs/architecture.md`}>
            {home.buildLink}
          </a>
        </p>
      </section>
    </>
  );
}
