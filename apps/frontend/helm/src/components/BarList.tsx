import type { ReactNode } from 'react';

interface Row {
  key: string;
  label: ReactNode;
  value: number;
  /** What is written at the end of the row. */
  text: ReactNode;
}

/**
 * Amounts to compare, longest names included: the label over its bar, the
 * number beside it, so nothing has to be read off an axis.
 */
export function BarList({ rows, max }: { rows: Row[]; max?: number }) {
  const full = max ?? Math.max(1, ...rows.map((row) => row.value));
  return (
    <ul className="flex flex-col gap-3">
      {rows.map(({ key, label, value, text }) => (
        <li key={key}>
          <div className="flex items-baseline justify-between gap-3 text-ui text-body">
            <span
              className="min-w-0 truncate"
              title={typeof label === 'string' ? label : undefined}
            >
              {label}
            </span>
            <span className="shrink-0 font-medium text-heading tabular-nums">
              {text}
            </span>
          </div>
          <div className="mt-1.5 h-1.5 rounded-full bg-border-soft">
            <div
              className="h-full rounded-full bg-chart"
              style={{ width: `${(100 * value) / full}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}
