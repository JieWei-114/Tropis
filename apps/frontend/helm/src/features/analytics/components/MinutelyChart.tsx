import { useMemo } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useTranslation } from 'react-i18next';
import type { MinutelyStat } from '../../../lib/api';
import { useFormat } from '../../../lib/format';
import { byMinute, type Minute } from '../minutes';
import { EventBadge } from './EventBadge';

function MinuteTooltip({ row }: { row?: Minute }) {
  const { t } = useTranslation();
  if (!row) return null;
  return (
    <div className="rounded-lg border border-border bg-popover px-3 py-2 text-xs shadow-md">
      <p className="mb-1.5 font-semibold text-heading">{row.time}</p>
      {row.types.length === 0 && (
        <p className="text-muted">{t('analytics.minutely.none')}</p>
      )}
      {row.types.map(({ eventType, count }) => (
        <p key={eventType} className="flex justify-between gap-4">
          <EventBadge type={eventType} />
          <span className="text-heading tabular-nums">{count}</span>
        </p>
      ))}
    </div>
  );
}

const TICK = { fill: 'var(--muted)', fontSize: 11 };

export function MinutelyChart({
  data,
  until,
}: {
  data: MinutelyStat[];
  /** When the data was read. */
  until: number;
}) {
  const { t } = useTranslation();
  const { minute } = useFormat();
  const rows = useMemo(
    () => byMinute(data, until, minute),
    [data, until, minute],
  );
  // A gap in the colour of the card keeps the two parts of a bar apart.
  const bar = {
    stackId: 'minute',
    stroke: 'var(--card)',
    strokeWidth: 1,
    isAnimationActive: false,
  };
  return (
    <ResponsiveContainer width="100%" height={260}>
      <BarChart data={rows} margin={{ top: 4, right: 0, left: 0, bottom: 0 }}>
        <CartesianGrid vertical={false} stroke="var(--border-soft)" />
        <XAxis
          dataKey="time"
          tick={TICK}
          tickLine={false}
          axisLine={{ stroke: 'var(--border)' }}
          minTickGap={32}
        />
        <YAxis
          width={32}
          tick={TICK}
          tickLine={false}
          axisLine={false}
          allowDecimals={false}
        />
        <Tooltip
          cursor={{ fill: 'var(--surface)' }}
          content={({ active, payload }) => (
            <MinuteTooltip
              row={active ? (payload[0]?.payload as Minute) : undefined}
            />
          )}
        />
        <Legend
          align="left"
          iconType="circle"
          iconSize={8}
          itemSorter={null}
          wrapperStyle={{ fontSize: 12, paddingTop: 8 }}
          // The dot beside it has the colour; as text it is hard to read.
          formatter={(name) => <span className="text-body">{name}</span>}
        />
        <Bar
          {...bar}
          dataKey="others"
          name={t('analytics.minutely.others')}
          fill="var(--chart-main)"
        />
        <Bar
          {...bar}
          dataKey="errors"
          name={t('analytics.minutely.errors')}
          fill="var(--chart-errors)"
          radius={[2, 2, 0, 0]}
        />
      </BarChart>
    </ResponsiveContainer>
  );
}
