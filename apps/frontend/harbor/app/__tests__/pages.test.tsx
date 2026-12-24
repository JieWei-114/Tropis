import { readdirSync } from 'node:fs';
import { render, screen } from '@testing-library/react';
import type { Metadata } from 'next';
import { describe, expect, it, vi } from 'vitest';
import { LOCALES } from '@/lib/locale';
import { PAGES } from '@/lib/pages';
import * as changelog from '../[locale]/changelog/page';
import * as home from '../[locale]/page';
import * as pricing from '../[locale]/pricing/page';
import * as status from '../[locale]/status/page';
import robots from '../robots';
import sitemap from '../sitemap';

// Rendered as the server does: the page awaited, its async children left out.
vi.mock('@/features/status', () => ({
  StatusList: () => null,
  LiveAnswers: () => null,
}));
vi.mock('@/features/changelog', () => ({ ReleaseList: () => null }));
vi.mock('@/features/poll', () => ({ PollForm: () => null }));

interface PageModule {
  default: (props: {
    params: Promise<{ locale: string }>;
  }) => Promise<React.ReactNode>;
  generateMetadata: (props: {
    params: Promise<{ locale: string }>;
  }) => Promise<Metadata>;
}
const MODULES: Record<string, PageModule> = {
  '/': home,
  '/pricing': pricing,
  '/changelog': changelog,
  '/status': status,
};

describe('pages', () => {
  it('are all known to lib/pages.ts, or they would answer 404', () => {
    const files = readdirSync('app/[locale]', { recursive: true })
      .map(String)
      .filter((f) => /(^|\/)page\.tsx$/.test(f) && !f.includes('[...rest]'));
    const paths = files.map((f) => `/${f.replace(/\/?page\.tsx$/, '')}`);
    expect(paths.sort()).toEqual(PAGES.map(({ path }) => path).sort());
  });

  describe.each(PAGES.map(({ path }) => path))('%s', (path) => {
    it.each(LOCALES)('has content, and its own address in %s', async (l) => {
      // Arrange
      const page = MODULES[path];
      const props = { params: Promise.resolve({ locale: l }) };

      // Act
      render(await page.default(props));
      const metadata = await page.generateMetadata(props);

      // Assert
      expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
      expect(String(metadata.title)).not.toBe('');
      expect(String(metadata.description).length).toBeGreaterThan(20);
      const rest = path === '/' ? '' : path;
      expect(metadata.alternates).toEqual({
        canonical: l === 'en' ? path : `/zh${rest}`,
        languages: { en: path, 'zh-Hans': `/zh${rest}`, 'x-default': path },
      });
    });
  });
});

describe('for search engines', () => {
  it('lists every page in every language once, with full addresses', () => {
    const urls = sitemap().map(({ url }) => url);
    expect(urls).toHaveLength(PAGES.length * LOCALES.length);
    expect(new Set(urls).size).toBe(urls.length);
    expect(urls).toContain('http://localhost:4000/');
    expect(urls).toContain('http://localhost:4000/zh/pricing');
  });

  it('lets everything be read, and says where the sitemap is', () => {
    expect(robots()).toEqual({
      rules: { userAgent: '*', allow: '/' },
      sitemap: 'http://localhost:4000/sitemap.xml',
    });
  });
});
