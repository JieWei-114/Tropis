/**
 * <Seo> — per-page SEO metadata. Drop one into any page component and it
 * sets the document <title>, meta description, canonical URL, and the
 * Open Graph / Twitter Card tags used by Google and social-share previews.
 *
 *   <Seo
 *     title="Pricing"
 *     description="Simple, transparent pricing for teams of every size."
 *     path="/pricing"
 *   />
 *
 * It writes the tags index.html already has instead of rendering its own:
 * React 19 would add a second <title> next to the static one, and a browser
 * shows the first. Unmounting puts the previous values back.
 *
 * NOTE: this app is a client-rendered SPA. These tags are correct for Google
 * (it executes JS) and for social scrapers *if* the target route is
 * pre-rendered/SSR'd. For public marketing pages that must rank everywhere,
 * pair this with a pre-render/SSG step (see docs) — the component stays the same.
 */

import { useEffect } from 'react';
import { env } from '../../lib/env';

const SITE_NAME = 'Tropis';
const DEFAULT_DESCRIPTION =
  'Tropis — the keel. The foundation every product is built on.';
/** Default social-share image; place a 1200×630 PNG at public/og-default.png. */
const DEFAULT_OG_IMAGE = '/og-default.png';

interface SeoProps {
  /** Page title; rendered as "Title · Tropis" (omit for the bare site name). */
  title?: string;
  /** Meta description — aim for 120–160 characters. */
  description?: string;
  /** Absolute-from-root path for the canonical URL, e.g. "/pricing". */
  path?: string;
  /** Absolute or root-relative image URL for OG/Twitter cards. */
  image?: string;
  /** og:type — "website" (default) or "article" for blog posts. */
  type?: 'website' | 'article';
  /** Set true on private/app routes so crawlers skip them. */
  noindex?: boolean;
}

function absolute(pathOrUrl: string): string {
  if (/^https?:\/\//.test(pathOrUrl)) return pathOrUrl;
  return `${env.VITE_SITE_URL.replace(/\/$/, '')}${pathOrUrl.startsWith('/') ? '' : '/'}${pathOrUrl}`;
}

/** Sets one <meta> or <link> of the head; the result undoes it. */
function setTag(
  tag: 'meta' | 'link',
  [key, name]: [key: string, name: string],
  attribute: 'content' | 'href',
  value: string,
): () => void {
  const found = document.head.querySelector(`${tag}[${key}="${name}"]`);
  if (found) {
    const before = found.getAttribute(attribute) ?? '';
    found.setAttribute(attribute, value);
    return () => found.setAttribute(attribute, before);
  }
  const added = document.createElement(tag);
  added.setAttribute(key, name);
  added.setAttribute(attribute, value);
  document.head.append(added);
  return () => added.remove();
}

export function Seo({
  title,
  description = DEFAULT_DESCRIPTION,
  path,
  image = DEFAULT_OG_IMAGE,
  type = 'website',
  noindex = false,
}: SeoProps) {
  const fullTitle = title ? `${title} · ${SITE_NAME}` : SITE_NAME;
  const canonical = path ? absolute(path) : undefined;
  const ogImage = absolute(image);

  useEffect(() => {
    const titleBefore = document.title;
    document.title = fullTitle;
    const meta = (key: 'name' | 'property', name: string, value: string) =>
      setTag('meta', [key, name], 'content', value);
    const undo = [
      meta('name', 'description', description),
      // Open Graph (Facebook, LinkedIn, WhatsApp, WeChat, …)
      meta('property', 'og:site_name', SITE_NAME),
      meta('property', 'og:type', type),
      meta('property', 'og:title', fullTitle),
      meta('property', 'og:description', description),
      meta('property', 'og:image', ogImage),
      // Twitter / X card
      meta('name', 'twitter:card', 'summary_large_image'),
      meta('name', 'twitter:title', fullTitle),
      meta('name', 'twitter:description', description),
      meta('name', 'twitter:image', ogImage),
    ];
    if (canonical) {
      undo.push(
        setTag('link', ['rel', 'canonical'], 'href', canonical),
        meta('property', 'og:url', canonical),
      );
    }
    if (noindex) undo.push(meta('name', 'robots', 'noindex, nofollow'));
    return () => {
      document.title = titleBefore;
      for (const restore of undo.reverse()) restore();
    };
  }, [canonical, description, fullTitle, noindex, ogImage, type]);

  return null;
}
