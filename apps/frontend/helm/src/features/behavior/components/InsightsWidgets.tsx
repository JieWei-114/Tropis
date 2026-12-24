/**
 * BEHAVIOR FEATURE — what people did in the last days, from the tracking
 * events. Loading, failed and empty are the panel's around them
 * (features/errors, QueryPanel), which the page puts there.
 */
import { useTranslation } from 'react-i18next';
import { BarList } from '../../../components/BarList';
import { useFormat } from '../../../lib/format';
import type { useTrackingInsights } from '../api/queries';

type Insights = NonNullable<ReturnType<typeof useTrackingInsights>['data']>;

/** `button.click` in words; an event nobody named yet keeps its own. */
function useEventName() {
  const { t } = useTranslation();
  return (event: string) =>
    t(`behavior.names.${event.replace(/\./g, '_')}`, { defaultValue: event });
}

export function TopPages({ rows }: { rows: Insights['topPages'] }) {
  const format = useFormat();
  return (
    <BarList
      rows={rows.map(({ page, count }) => ({
        key: page,
        label: page,
        value: count,
        text: format.number(count),
      }))}
    />
  );
}

export function TopActions({ rows }: { rows: Insights['eventsByName'] }) {
  const name = useEventName();
  const format = useFormat();
  return (
    <BarList
      rows={rows.map(({ eventName, count }) => ({
        key: eventName,
        label: name(eventName),
        value: count,
        text: format.number(count),
      }))}
    />
  );
}

/** Days as columns are a trend; seven of them are quicker read as a list. */
export function DailyVisitors({ rows }: { rows: Insights['dailyUniques'] }) {
  const format = useFormat();
  return (
    <BarList
      rows={rows.map(({ day, uniques }) => ({
        key: day,
        label: format.day(day),
        value: uniques,
        text: format.number(uniques),
      }))}
    />
  );
}

export function Funnel({ rows }: { rows: Insights['funnel'] }) {
  const name = useEventName();
  const format = useFormat();
  const base = Math.max(1, rows[0]?.users ?? 0);
  return (
    <BarList
      max={base}
      rows={rows.map(({ step, users }, i) => ({
        key: step,
        label: `${i + 1}. ${name(step)}`,
        value: users,
        text: (
          <>
            {format.number(users)}
            <span className="ml-2 font-normal text-muted">
              {Math.round((100 * users) / base)}%
            </span>
          </>
        ),
      }))}
    />
  );
}
