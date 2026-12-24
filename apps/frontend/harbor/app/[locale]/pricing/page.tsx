import type { Metadata } from 'next';
import { messagesFor } from '@/lib/messages';
import { localeOf, pageMetadata, type LocaleParams } from '@/lib/page';
import { SOURCE_URL } from '@/lib/site';

// Rendered once, then the same for everybody.
export const dynamic = 'force-static';

export async function generateMetadata({
  params,
}: LocaleParams): Promise<Metadata> {
  const locale = await localeOf(params);
  const { metaTitle, metaDescription } = messagesFor(locale).pricing;
  return pageMetadata(locale, '/pricing', metaTitle, metaDescription);
}

export default async function PricingPage({ params }: LocaleParams) {
  const { pricing } = messagesFor(await localeOf(params));
  return (
    <section className="page">
      <h1>{pricing.title}</h1>
      <p className="intro">{pricing.intro}</p>
      <div className="lists">
        <div className="panel">
          <h2>{pricing.includedTitle}</h2>
          <ul>
            {pricing.included.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
        <div className="panel">
          <h2>{pricing.needTitle}</h2>
          <ul>
            {pricing.need.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      </div>
      <a className="btn btn-primary" href={SOURCE_URL}>
        {pricing.action}
      </a>
    </section>
  );
}
