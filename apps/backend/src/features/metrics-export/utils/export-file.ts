import type { WarehouseValue } from '../../../infrastructure/warehouse/warehouse.port';

/** Where an export's file is, within the tenant's objects. */
export const exportFileKey = (id: string): string =>
  `metrics-exports/${id}.csv`;

/** What the browser saves it as. */
export const exportFileName = (e: {
  metric: string;
  firstDay: string;
  lastDay: string;
}): string => `${e.metric}_${e.firstDay}_${e.lastDay}.csv`;

/**
 * RFC 4180. A text that a spreadsheet would run as a formula gets a quote in
 * front: event names come from whoever sends events.
 */
export function toCsv(
  columns: readonly string[],
  rows: readonly WarehouseValue[][],
): string {
  return [columns, ...rows]
    .map((row) => `${row.map(cell).join(',')}\r\n`)
    .join('');
}

function cell(value: WarehouseValue): string {
  if (value === null) return '';
  if (typeof value !== 'string') return String(value);
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
