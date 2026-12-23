/**
 * BEHAVIOR FEATURE — dashboard widgets for tracking insights: tables and bars
 * of data that is there. Loading, failed and empty are the panel's around
 * them (features/errors, QueryPanel), which the page puts there.
 */
import { useTranslation } from 'react-i18next';
import { useFormat } from '../../../lib/format';
import type { useTrackingInsights } from '../../../state/tanstack/useTrackingQuery';

type Insights = NonNullable<ReturnType<typeof useTrackingInsights>['data']>;

export function TopPagesTable({ rows }: { rows: Insights['topPages'] }) {
  const { t } = useTranslation();
  const format = useFormat();
  return (
    <>
      <div className="overflow-x-auto rounded-xl border border-border max-md:max-w-full">
        <table className="w-full border-collapse text-[13px] max-md:min-w-[560px] [&_tbody_tr]:border-b [&_tbody_tr]:border-border-soft [&_tbody_tr:hover]:bg-surface [&_tbody_tr:last-child]:border-b-0 [&_td]:px-4 [&_td]:py-[11px] [&_td]:align-middle [&_td]:text-body">
          <thead className="bg-surface">
            <tr>
              <th className="border-b border-border px-4 py-[11px] text-left text-[11px] font-semibold tracking-[0.5px] text-muted uppercase">
                {t('behavior.table.page')}
              </th>
              <th className="border-b border-border px-4 py-[11px] text-left text-[11px] font-semibold tracking-[0.5px] text-muted uppercase">
                {t('behavior.table.views')}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.page}>
                <td className="font-mono text-xs text-primary-soft">
                  {p.page}
                </td>
                <td>{format.number(p.count)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function EventsByNameChart({
  rows,
}: {
  rows: Insights['eventsByName'];
}) {
  const format = useFormat();
  const maxEventCount = Math.max(1, ...rows.map((e) => e.count));
  return (
    <>
      {rows.map((e) => (
        <div key={e.eventName} className="mb-2.5">
          <div className="mb-1 flex justify-between text-xs text-body">
            <span className="font-mono text-xs text-primary-soft">
              {e.eventName}
            </span>
            <span>{format.number(e.count)}</span>
          </div>
          <div className="h-2 rounded bg-border-soft">
            <div
              className="h-2 rounded bg-primary"
              style={{ width: `${(e.count / maxEventCount) * 100}%` }}
            />
          </div>
        </div>
      ))}
    </>
  );
}

export function DailyUniquesTable({
  rows,
}: {
  rows: Insights['dailyUniques'];
}) {
  const { t } = useTranslation();
  const format = useFormat();
  return (
    <>
      <div className="overflow-x-auto rounded-xl border border-border max-md:max-w-full">
        <table className="w-full border-collapse text-[13px] max-md:min-w-[560px] [&_tbody_tr]:border-b [&_tbody_tr]:border-border-soft [&_tbody_tr:hover]:bg-surface [&_tbody_tr:last-child]:border-b-0 [&_td]:px-4 [&_td]:py-[11px] [&_td]:align-middle [&_td]:text-body">
          <thead className="bg-surface">
            <tr>
              <th className="border-b border-border px-4 py-[11px] text-left text-[11px] font-semibold tracking-[0.5px] text-muted uppercase">
                {t('behavior.table.day')}
              </th>
              <th className="border-b border-border px-4 py-[11px] text-left text-[11px] font-semibold tracking-[0.5px] text-muted uppercase">
                {t('behavior.table.uniques')}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((d) => (
              <tr key={d.day}>
                <td className="font-mono text-xs text-primary-soft">{d.day}</td>
                <td>{format.number(d.uniques)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function FunnelChart({ rows }: { rows: Insights['funnel'] }) {
  const format = useFormat();
  const base = Math.max(1, rows[0]?.users ?? 0);
  return (
    <>
      <div className="flex flex-col gap-2.5">
        {rows.map((s, i) => {
          const pct = Math.round((100 * s.users) / base);
          return (
            <div key={s.step} className="flex flex-col gap-1">
              <div className="flex items-baseline justify-between text-[13px]">
                <span className="font-mono text-xs text-primary-soft">
                  {i + 1}. {s.step}
                </span>
                <span className="text-body">
                  {format.number(s.users)}
                  <span className="ml-2 text-xs text-muted">{pct}%</span>
                </span>
              </div>
              <div className="h-2.5 overflow-hidden rounded-full bg-surface">
                <div
                  className="h-full rounded-full bg-primary transition-[width] duration-500"
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}
