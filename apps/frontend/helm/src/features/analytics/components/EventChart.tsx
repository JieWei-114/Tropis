import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from 'recharts';
import type { EventTypeStat } from '../../../lib/api';
import { eventColor } from '../eventColors';

interface Props {
  data: EventTypeStat[];
}

export function EventChart({ data }: Props) {
  return (
    <ResponsiveContainer width="100%" height={260}>
      <BarChart data={data} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border-soft)" />
        <XAxis
          dataKey="eventType"
          tick={{ fill: 'var(--muted)', fontSize: 12 }}
        />
        <YAxis tick={{ fill: 'var(--muted)', fontSize: 12 }} />
        <Tooltip
          cursor={{ fill: 'var(--surface)' }}
          contentStyle={{
            background: 'var(--card)',
            border: '1px solid var(--border)',
            borderRadius: 10,
          }}
          labelStyle={{ color: 'var(--heading)' }}
          itemStyle={{ color: 'var(--muted)' }}
        />
        <Bar dataKey="count" radius={[6, 6, 0, 0]}>
          {data.map((entry) => (
            <Cell key={entry.eventType} fill={eventColor(entry.eventType)} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}
