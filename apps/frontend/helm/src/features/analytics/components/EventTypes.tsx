import { BarList } from '../../../components/BarList';
import type { EventTypeStat } from '../../../lib/api';
import { useFormat } from '../../../lib/format';
import { EventBadge } from './EventBadge';

export function EventTypes({ rows }: { rows: EventTypeStat[] }) {
  const format = useFormat();
  return (
    <BarList
      rows={rows.map(({ eventType, count }) => ({
        key: eventType,
        label: <EventBadge type={eventType} />,
        value: count,
        text: format.number(count),
      }))}
    />
  );
}
