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
  const dateTime = new Intl.DateTimeFormat(language, {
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
  const day = new Intl.DateTimeFormat(language, {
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
    /** The day as well, for a time of the last weeks: without its year. */
    dateTime: (at: number | Date) => dateTime.format(at),
    /** 14:03 */
    minute: (at: number | Date) => minute.format(at),
    /** Tue, Mar 3 of 2026-03-03 */
    day: (date: string) => day.format(new Date(date)),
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
