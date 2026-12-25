import type { Metadata } from 'next';
import Link from 'next/link';
import { LANGUAGE_TAG, LOCALES, localePath } from '@/lib/locale';
import { messagesFor } from '@/lib/messages';
import { localeOf, type LocaleParams } from '@/lib/page';
import {
  consoleUrl,
  otlpBrowserUrl,
  release,
  SITE_NAME,
  siteUrl,
  SOURCE_URL,
} from '@/lib/site';
import { LanguageLink } from '@/components/LanguageLink';
import { Telemetry } from '@/features/telemetry';
import '@tropis/design-tokens/tokens.css';
import '@tropis/design-tokens/system-dark.css';
import '../globals.css';

/**
 * Tells Next which pages it may keep. The copies it makes at build time are
 * never served: cache-handler.mjs does not know them, so each page is rendered
 * on its first visit and kept from then on. That way it holds the addresses of
 * the environment it runs in, and one image serves them all. The readiness
 * probe is each pod's first visitor.
 */
export const generateStaticParams = () => LOCALES.map((locale) => ({ locale }));

export const generateMetadata = (): Metadata => ({
  // Pages give their addresses as paths; this makes them absolute.
  metadataBase: new URL(siteUrl()),
  title: { default: SITE_NAME, template: `%s · ${SITE_NAME}` },
});

export default async function RootLayout({
  children,
  params,
}: LocaleParams & { children: React.ReactNode }) {
  const locale = await localeOf(params);
  const { nav, foot } = messagesFor(locale);
  const telemetry = otlpBrowserUrl();
  return (
    <html lang={LANGUAGE_TAG[locale]}>
      <body>
        <a className="skip" href="#content">
          {nav.skip}
        </a>
        <header className="top">
          <div className="bar">
            <Link className="brand" href={localePath(locale, '/')}>
              <span className="mark" aria-hidden="true" />
              {SITE_NAME}
            </Link>
            <nav aria-label={nav.label}>
              <Link href={localePath(locale, '/status')}>{nav.status}</Link>
              <Link href={localePath(locale, '/changelog')}>
                {nav.changelog}
              </Link>
              <Link href={localePath(locale, '/pricing')}>{nav.pricing}</Link>
            </nav>
            <a className="btn" href={consoleUrl()}>
              {nav.console}
            </a>
          </div>
        </header>
        <main id="content">{children}</main>
        <footer className="foot">
          <div className="bar">
            <p>{foot.line}</p>
            <div>
              <a href={SOURCE_URL}>{foot.source}</a>
              <LanguageLink label={foot.language} locale={locale} />
            </div>
          </div>
        </footer>
        {telemetry && <Telemetry url={telemetry} release={release()} />}
      </body>
    </html>
  );
}
