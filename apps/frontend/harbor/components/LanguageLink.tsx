'use client';

import { usePathname } from 'next/navigation';

/**
 * The same page in the other language. In the browser, because the layout
 * does not know which page it is around. A plain link: the whole document
 * changes its language.
 */
export function LanguageLink({
  label,
  locale,
}: {
  label: string;
  locale: 'en' | 'zh';
}) {
  // The address as the server or the browser sees it, prefix or not.
  const page = usePathname().replace(/^\/(en|zh)(?=\/|$)/, '') || '/';
  const chinese = page === '/' ? '/zh' : `/zh${page}`;
  return (
    <nav aria-label={label}>
      {locale === 'en' ? (
        <a href={chinese} hrefLang="zh-Hans" lang="zh-Hans">
          中文
        </a>
      ) : (
        <a href={page} hrefLang="en" lang="en">
          English
        </a>
      )}
    </nav>
  );
}
