import { useMemo } from 'react';
import { z } from 'zod';
import { useUrlState } from '../../lib/useUrlState';

const DAY = z.iso.date().or(z.literal('')).catch('');

/** What the audit log shows, in the URL: a link brings the same entries up. */
const viewSchema = z.object({
  who: z.string().trim().max(128).catch(''),
  action: z.string().trim().max(64).catch(''),
  result: z.enum(['', 'success', 'error']).catch(''),
  from: DAY,
  to: DAY,
});
export type AuditView = z.infer<typeof viewSchema>;

const DEFAULT_DAYS = 7;
/** The server reads no more in one go. */
export const MAX_DAYS = 366;

/** A local day as an <input type="date"> writes it. */
export function dayOf(date: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** The last seven days, today included, unless the URL says otherwise. */
export function useAuditView() {
  const [url, set] = useUrlState(viewSchema);
  const today = dayOf(new Date());
  const view = useMemo(() => {
    const to = url.to || today;
    const first = new Date(`${to}T00:00:00`);
    first.setDate(first.getDate() - DEFAULT_DAYS + 1);
    return { ...url, to, from: url.from || dayOf(first) };
  }, [url, today]);
  return [view, set] as const;
}

/** Days the view covers, both included; 0 or less when they are swapped. */
export const daysOf = ({ from, to }: AuditView) =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
