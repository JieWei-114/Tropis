import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from 'i18next';
import operations from '../../locales/en/operations.json';
import stack from '../../locales/en/stack.json';
import { addEnglish, i18nReady } from '../i18n';

describe('languages', () => {
  afterEach(() => i18n.changeLanguage('en'));

  it('loads Chinese when it is chosen, and says all English does', async () => {
    await i18nReady;
    expect(i18n.hasResourceBundle('zh', 'translation')).toBe(false);

    [operations, stack].forEach(addEnglish);
    await i18n.changeLanguage('zh-CN');

    expect(i18n.t('nav.points')).toBe('点数');
    expect(document.documentElement.lang).toMatch(/^zh/);
    expect(keysOf('zh')).toEqual(keysOf('en'));
  });
});

describe('the first language', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it.each([
    [['zh-TW', 'en'], 'zh', '取消'],
    [['fr-FR', 'zh'], 'zh', '取消'],
    [['fr-FR'], 'en', 'Cancel'],
  ])('of a browser that speaks %j is %s', async (browser, language, cancel) => {
    const app = await open(browser);
    expect(app.language).toBe(language);
    expect(app.t('common.cancel')).toBe(cancel);
    expect(document.documentElement.lang).toBe(language);
  });

  it('is the one chosen on an earlier visit', async () => {
    await (await open(['zh-CN'])).changeLanguage('en');
    expect((await open(['zh-CN'])).language).toBe('en');
  });

  it('is the browser’s where nothing can be kept', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect((await open(['zh-CN'])).language).toBe('zh');
  });
});

/** The language the app opens in, for one visit. */
async function open(browser: string[]) {
  vi.resetModules();
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(browser);
  const { i18nReady: ready } = await import('../i18n');
  await ready;
  return (await import('i18next')).default;
}

/** Every key of a language; plural forms, which differ by language, as one. */
function keysOf(language: string): string[] {
  const walk = (value: unknown, path: string): string[] =>
    typeof value === 'object' && value !== null
      ? Object.entries(value).flatMap(([k, v]) => walk(v, `${path}.${k}`))
      : [path.replace(/_(one|other)$/, '')];
  const all = walk(i18n.getResourceBundle(language, 'translation'), '');
  return [...new Set(all)].sort();
}
