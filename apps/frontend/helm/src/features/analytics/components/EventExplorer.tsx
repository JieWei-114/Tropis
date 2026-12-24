import { useTranslation } from 'react-i18next';
import { VirtualRows } from '../../../components/VirtualRows';
import type { AnalyticsEvent } from '../../../lib/api';
import { useFormat } from '../../../lib/format';
import { EventBadge } from './EventBadge';

interface Props {
  events: AnalyticsEvent[];
  /** Loads the next page; undefined when there is none. */
  onMore?: () => void;
}

export function EventExplorer({ events, onMore }: Props) {
  const { t } = useTranslation();
  const format = useFormat();
  return (
    <>
      <VirtualRows
        label={t('analytics.explorer.title')}
        columns="8rem minmax(6rem, 1fr) minmax(8rem, 2fr) 10rem"
        phoneColumns="6.5rem minmax(0, 1fr)"
        phoneHides={[2, 3]}
        head={[
          t('analytics.explorer.type'),
          t('analytics.explorer.user'),
          t('analytics.explorer.metadata'),
          t('analytics.explorer.time'),
        ]}
        rows={events}
        rowKey={(e) => e.eventId}
        cells={(e) => [
          <EventBadge type={e.eventType} />,
          <>
            {e.userId}
            {/* Under the user on a phone, where a column of its own would
                leave the IDs cut to the same few characters. */}
            <span className="block truncate text-micro leading-tight text-muted tabular-nums md:hidden">
              {format.dateTime(e.timestamp)}
            </span>
          </>,
          <span className="font-mono text-xs text-muted">
            {JSON.stringify(e.metadata)}
          </span>,
          <time
            className="text-xs text-muted tabular-nums"
            dateTime={new Date(e.timestamp).toISOString()}
          >
            {format.dateTime(e.timestamp)}
          </time>,
        ]}
        onNearEnd={onMore}
      />
      <p className="mt-2 text-xs text-muted" role="status">
        {t('analytics.explorer.loaded', {
          shown: format.number(events.length),
        })}
        {' · '}
        {onMore ? t('analytics.explorer.more') : t('analytics.explorer.end')}
      </p>
    </>
  );
}
