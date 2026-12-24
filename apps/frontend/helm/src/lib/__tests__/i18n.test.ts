import { afterEach, describe, expect, it } from 'vitest';
import i18n from 'i18next';
import { i18nReady } from '../i18n';

describe('languages', () => {
  afterEach(() => i18n.changeLanguage('en'));

  it('loads Chinese when it is chosen, and says all English does', async () => {
    await i18nReady;
    expect(i18n.hasResourceBundle('zh', 'translation')).toBe(false);

    await i18n.changeLanguage('zh-CN');

    expect(i18n.t('nav.points')).toBe('点数');
    expect(document.documentElement.lang).toMatch(/^zh/);
    expect(keysOf('zh')).toEqual(keysOf('en'));
  });
});

/** Every key of a language; plural forms, which differ by language, as one. */
function keysOf(language: string): string[] {
  const walk = (value: unknown, path: string): string[] =>
    typeof value === 'object' && value !== null
      ? Object.entries(value).flatMap(([k, v]) => walk(v, `${path}.${k}`))
      : [path.replace(/_(one|other)$/, '')];
  const all = walk(i18n.getResourceBundle(language, 'translation'), '');
  return [...new Set(all)].sort();
}
