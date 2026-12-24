import { useTranslation } from 'react-i18next';
import type { AnalyticsEvent } from '../../../lib/api';
import { useFormat } from '../../../lib/format';
import { EventBadge } from './EventBadge';

interface Props {
  events: AnalyticsEvent[];
}

export function LiveFeed({ events }: Props) {
  const { t } = useTranslation();
  const format = useFormat();
  return (
    <div
      role="region"
      aria-label={t('analytics.liveFeed')}
      // Nothing in it takes focus, so without this a keyboard cannot scroll it.
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={0}
      className="h-65 overflow-y-auto"
    >
      <ul className="flex list-none flex-col divide-y divide-border-soft">
        {events.map((e) => (
          <li
            key={e.eventId}
            className="feed-item flex animate-fade-in items-center gap-3 py-2 text-ui"
          >
            <EventBadge type={e.eventType} />
            <span
              className="min-w-0 flex-1 truncate text-xs text-muted"
              title={e.userId}
            >
              {e.userId}
            </span>
            <span className="shrink-0 text-xs whitespace-nowrap text-faint tabular-nums">
              {format.time(e.timestamp)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
