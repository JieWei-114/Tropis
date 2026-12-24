import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * Numbers and times in the language the console is set to. `toLocaleString()`
 * without a locale follows the browser instead, so a console switched to
 * Chinese in an English browser would mix both.
 *
 * Times are in the viewer's own time zone; `zone` names it, for a chart whose
 * axis would otherwise leave open which one it means.
 */
export function createFormat(language: string) {
  const number = new Intl.NumberFormat(language);
  const time = new Intl.DateTimeFormat(language, { timeStyle: 'medium' });
  // Without the year, unless it is another one: March 3 of last year must not
  // read like this year's.
  const withYear = (options: Intl.DateTimeFormatOptions) => {
    const short = new Intl.DateTimeFormat(language, options);
    const long = new Intl.DateTimeFormat(language, {
      ...options,
      year: 'numeric',
    });
    return (at: Date, year: number) =>
      (year === new Date().getFullYear() ? short : long).format(at);
  };
  const dateTime = withYear({
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
  const minute = new Intl.DateTimeFormat(language, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  // A calendar day has no time zone: read in any other than UTC, it can be
  // the day before.
  const day = withYear({
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
  const list = new Intl.ListFormat(language);
  const zone =
    new Intl.DateTimeFormat(language, { timeZoneName: 'short' })
      .formatToParts()
      .find((part) => part.type === 'timeZoneName')?.value ?? '';
  return {
    number: (n: number) => number.format(n),
    /** 14:03:27 as the language writes it. */
    time: (at: number | Date) => time.format(at),
    /** The day as well. */
    dateTime: (at: number | Date) => {
      const date = new Date(at);
      return dateTime(date, date.getFullYear());
    },
    /** 14:03 */
    minute: (at: number | Date) => minute.format(at),
    /** Tue, Mar 3 of 2026-03-03 */
    day: (iso: string) => {
      const date = new Date(iso);
      return day(date, date.getUTCFullYear());
    },
    /** a, b, and c */
    list: (items: string[]) => list.format(items),
    zone,
  };
}

export function useFormat() {
  const { i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? 'en';
  return useMemo(() => createFormat(language), [language]);
}
