/**
 * i18n convention: react-i18next; English comes with the app, another
 * language is loaded when it is the one in use.
 *
 * - Default (and fallback) language is **English** — the e2e suite selects by
 *   visible EN text, so `en/common.json` strings are contract-stable.
 * - The first language is the one chosen here before (localStorage), else the
 *   first of the browser's that we have.
 * - The English of a page few people open stays out of the first download: a
 *   file of its own, which the page adds as it loads (`addEnglish`). Chinese is
 *   one file, loaded only by those who use it.
 * - Keys are namespaced by feature (`users.*`, `auth.*`, `analytics.*`, …)
 *   plus `common.*` for cross-feature strings.
 * - zod validation messages: schemas are built inside the component with the
 *   `t` function (`makeSchema(t)`), memoized on `[t]` so messages re-resolve
 *   when the language changes. See LoginForm.tsx / UserModal.tsx.
 * - `<html lang>` is kept in sync via the `languageChanged` listener below.
 */
import i18n, { type BackendModule } from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../locales/en/common.json';

const SUPPORTED_LANGUAGES = ['en', 'zh'] as const;

/** One entry per language that is not English, the fallback of them all. */
const load: Record<string, () => Promise<{ default: object }>> = {
  zh: () => import('../locales/zh/common.json'),
};

const backend: BackendModule = {
  type: 'backend',
  init: () => undefined,
  read: (language, _namespace, done) => {
    // Where it cannot be loaded, the app speaks English instead of nothing.
    load[language]?.().then(
      (file) => done(null, file.default),
      (err: Error) => done(err, null),
    );
  },
};

const CHOSEN = 'i18nextLng';

/** Null too where the browser keeps nothing for this site. */
function chosen(): string | null {
  try {
    return localStorage.getItem(CHOSEN);
  } catch {
    return null;
  }
}

function firstLanguage(): string | undefined {
  return [chosen(), ...navigator.languages]
    .map((language) => language?.split('-')[0]) // zh-CN reads zh
    .find((language) => SUPPORTED_LANGUAGES.some((ours) => ours === language));
}

/** Settles once the first language is there: render after it. */
export const i18nReady = i18n
  .use(backend)
  .use(initReactI18next)
  .init({
    resources: { en: { translation: en } },
    partialBundledLanguages: true, // the rest come from `backend`
    lng: firstLanguage() ?? 'en',
    load: 'languageOnly', // zh-CN reads zh
    fallbackLng: 'en',
    supportedLngs: [...SUPPORTED_LANGUAGES],
    interpolation: { escapeValue: false }, // React already escapes
  });

/** The English texts of one page, called where the page's module loads. */
export function addEnglish(texts: object): void {
  i18n.addResourceBundle('en', 'translation', texts, true);
}

// Keep <html lang> in sync with the active language (a11y / screen readers).
i18n.on('languageChanged', (lng) => {
  document.documentElement.lang = lng;
  try {
    localStorage.setItem(CHOSEN, lng);
  } catch {
    // Not kept: the next visit starts from the browser's languages again.
  }
});
if (typeof document !== 'undefined' && i18n.resolvedLanguage) {
  document.documentElement.lang = i18n.resolvedLanguage;
}
