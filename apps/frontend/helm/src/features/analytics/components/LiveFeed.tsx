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
      className="max-h-64 overflow-y-auto"
    >
      <ul className="flex list-none flex-col gap-2">
        {events.map((e) => (
          <li
            key={e.eventId}
            className="feed-item flex animate-fade-in items-center gap-2.5 rounded-md bg-background px-2.5 py-2"
          >
            <EventBadge type={e.eventType} />
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-body">
              {e.userId}
            </span>
            <span className="shrink-0 text-[11px] whitespace-nowrap text-faint">
              {format.time(e.timestamp)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
