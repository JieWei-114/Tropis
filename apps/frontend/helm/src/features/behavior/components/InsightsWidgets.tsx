/**
 * BEHAVIOR FEATURE — dashboard widgets for tracking insights.
 * Pure presentational: receive the query's `data`, `isLoading` and `error`
 * from the page (which owns the useTrackingInsights query) and render
 * tables/bars.
 */
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { errorMessage } from '../../../lib/error';
import type { useTrackingInsights } from '../../../state/tanstack/useTrackingQuery';

type Insights = NonNullable<ReturnType<typeof useTrackingInsights>['data']>;

interface WidgetProps {
  data?: Insights;
  isLoading: boolean;
  /** The query's error; with no data to show, the widget says so. */
  error?: unknown;
  onRetry?: () => void;
}

/**
 * The card every widget sits in. A failed query with nothing to show renders
 * the error and a retry, not the empty state: an outage must not look like a
 * quiet week. A failed refetch keeps the last data on screen.
 */
function WidgetCard({
  title,
  data,
  error,
  onRetry,
  children,
}: {
  title: string;
  data?: Insights;
  error?: unknown;
  onRetry?: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="rounded-xl border border-border bg-card p-5 max-md:p-3.5">
      <h3 className="mb-4 text-sm font-semibold text-body">{title}</h3>
      {error && !data ? (
        <div role="alert" className="flex flex-col items-start gap-2 py-4">
          <p className="text-[13px] text-danger">{t('behavior.loadFailed')}</p>
          <p className="text-xs text-muted">{errorMessage(error)}</p>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="cursor-pointer rounded-md border border-border bg-transparent px-3 py-1 text-xs text-soft hover:bg-surface"
            >
              {t('common.retry')}
            </button>
          )}
        </div>
      ) : (
        children
      )}
    </div>
  );
}

export function TopPagesTable({
  data,
  isLoading,
  error,
  onRetry,
}: WidgetProps) {
  const { t } = useTranslation();
  return (
    <WidgetCard
      title={t('behavior.topPages')}
      data={data}
      error={error}
      onRetry={onRetry}
    >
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
            {(data?.topPages ?? []).map((p) => (
              <tr key={p.page}>
                <td className="font-mono text-xs text-primary-soft">
                  {p.page}
                </td>
                <td>{p.count}</td>
              </tr>
            ))}
            {!isLoading && (data?.topPages.length ?? 0) === 0 && (
              <tr>
                <td
                  colSpan={2}
                  className="py-6 text-center text-[13px] text-muted"
                >
                  {t('behavior.noPageViews')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </WidgetCard>
  );
}

export function EventsByNameChart({
  data,
  isLoading,
  error,
  onRetry,
}: WidgetProps) {
  const { t } = useTranslation();
  const maxEventCount = Math.max(
    1,
    ...(data?.eventsByName.map((e) => e.count) ?? []),
  );
  return (
    <WidgetCard
      title={t('behavior.eventsByName')}
      data={data}
      error={error}
      onRetry={onRetry}
    >
      {(data?.eventsByName ?? []).map((e) => (
        <div key={e.eventName} className="mb-2.5">
          <div className="mb-1 flex justify-between text-xs text-body">
            <span className="font-mono text-xs text-primary-soft">
              {e.eventName}
            </span>
            <span>{e.count}</span>
          </div>
          <div className="h-2 rounded bg-border-soft">
            <div
              className="h-2 rounded bg-primary"
              style={{ width: `${(e.count / maxEventCount) * 100}%` }}
            />
          </div>
        </div>
      ))}
      {!isLoading && (data?.eventsByName.length ?? 0) === 0 && (
        <p className="py-6 text-center text-[13px] text-muted">
          {t('behavior.noEvents')}
        </p>
      )}
    </WidgetCard>
  );
}

export function DailyUniquesTable({
  data,
  isLoading,
  error,
  onRetry,
}: WidgetProps) {
  const { t } = useTranslation();
  return (
    <WidgetCard
      title={t('behavior.dailyUniques')}
      data={data}
      error={error}
      onRetry={onRetry}
    >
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
            {(data?.dailyUniques ?? []).map((d) => (
              <tr key={d.day}>
                <td className="font-mono text-xs text-primary-soft">{d.day}</td>
                <td>{d.uniques}</td>
              </tr>
            ))}
            {!isLoading && (data?.dailyUniques.length ?? 0) === 0 && (
              <tr>
                <td
                  colSpan={2}
                  className="py-6 text-center text-[13px] text-muted"
                >
                  {t('behavior.noData')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </WidgetCard>
  );
}

export function FunnelChart({ data, isLoading, error, onRetry }: WidgetProps) {
  const { t } = useTranslation();
  const steps = data?.funnel ?? [];
  const base = Math.max(1, steps[0]?.users ?? 0);
  return (
    <WidgetCard
      title={t('behavior.funnelTitle')}
      data={data}
      error={error}
      onRetry={onRetry}
    >
      <div className="flex flex-col gap-2.5">
        {steps.map((s, i) => {
          const pct = Math.round((100 * s.users) / base);
          return (
            <div key={s.step} className="flex flex-col gap-1">
              <div className="flex items-baseline justify-between text-[13px]">
                <span className="font-mono text-xs text-primary-soft">
                  {i + 1}. {s.step}
                </span>
                <span className="text-body">
                  {s.users}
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
        {!isLoading && steps.length === 0 && (
          <p className="py-6 text-center text-[13px] text-muted">
            {t('behavior.funnelEmpty')}
          </p>
        )}
      </div>
    </WidgetCard>
  );
}
