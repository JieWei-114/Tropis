import { useSyncExternalStore } from 'react';

/** Calls back when the theme changes: a class on <html> (app/ThemeProvider). */
function onThemeChange(changed: () => void): () => void {
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, { attributeFilter: ['class'] });
  return () => observer.disconnect();
}

/**
 * What colour tokens stand for in the theme on screen. CSS follows a theme by
 * itself; a canvas is painted with fixed colours and has to be told.
 */
export function useCssColors<K extends string>(
  tokens: Record<K, `--${string}`>,
): Record<K, string> {
  const joined = useSyncExternalStore(onThemeChange, () => {
    const style = getComputedStyle(document.documentElement);
    return Object.values<string>(tokens)
      .map((token) => style.getPropertyValue(token).trim() || '#808080')
      .join('|');
  });
  const values = joined.split('|');
  return Object.fromEntries(
    Object.keys(tokens).map((name, i) => [name, values[i]]),
  ) as Record<K, string>;
}
