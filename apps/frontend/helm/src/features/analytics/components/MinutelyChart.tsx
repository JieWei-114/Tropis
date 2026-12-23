import { useMemo } from 'react';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts';
import type { MinutelyStat } from '../../../lib/api';
import { useFormat } from '../../../lib/format';
import { eventColor } from '../eventColors';

interface Props {
  data: MinutelyStat[];
}

interface ChartRow {
  time: string;
  [eventType: string]: number | string;
}

/** One row per minute, one column per event type. */
function pivot(data: MinutelyStat[], minute: (at: number) => string) {
  const byWindow = new Map<number, ChartRow>();
  const eventTypes = new Set<string>();
  for (const { eventType, windowMs, count } of data) {
    eventTypes.add(eventType);
    const row = byWindow.get(windowMs) ?? { time: minute(windowMs) };
    row[eventType] = count;
    byWindow.set(windowMs, row);
  }
  return { rows: [...byWindow.values()], eventTypes: [...eventTypes] };
}

export function MinutelyChart({ data }: Props) {
  const { minute } = useFormat();
  const { rows, eventTypes } = useMemo(
    () => pivot(data, minute),
    [data, minute],
  );
  return (
    <ResponsiveContainer width="100%" height={260}>
      <LineChart data={rows} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border-soft)" />
        <XAxis dataKey="time" tick={{ fill: 'var(--muted)', fontSize: 11 }} />
        <YAxis
          tick={{ fill: 'var(--muted)', fontSize: 11 }}
          allowDecimals={false}
        />
        <Tooltip
          cursor={{ stroke: 'var(--edge)' }}
          contentStyle={{
            background: 'var(--card)',
            border: '1px solid var(--border)',
            borderRadius: 10,
          }}
          labelStyle={{ color: 'var(--heading)' }}
          itemStyle={{ color: 'var(--muted)' }}
        />
        <Legend
          wrapperStyle={{ fontSize: 12 }}
          // The line beside it has the colour; as text it is hard to read.
          formatter={(name) => <span className="text-body">{name}</span>}
        />
        {eventTypes.map((et) => (
          <Line
            key={et}
            type="monotone"
            dataKey={et}
            stroke={eventColor(et)}
            dot={false}
            strokeWidth={2}
          />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}
