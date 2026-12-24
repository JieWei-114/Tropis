import type { Locale } from '../locale';
import { en, type Messages } from './en';
import { zh } from './zh';

const MESSAGES: Record<Locale, Messages> = { en, zh };

export const messagesFor = (locale: Locale): Messages => MESSAGES[locale];
export type { Messages };

/** Puts values into a text: fill('{ms} ms', { ms: 12 }) is '12 ms'. */
export const fill = (text: string, values: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? ''));
