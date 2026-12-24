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
        columns="11rem 8rem minmax(9rem, 1fr) minmax(12rem, 2fr)"
        head={[
          t('analytics.explorer.time'),
          t('analytics.explorer.type'),
          t('analytics.explorer.user'),
          t('analytics.explorer.metadata'),
        ]}
        rows={events}
        rowKey={(e) => e.eventId}
        cells={(e) => [
          <span className="text-xs text-muted tabular-nums">
            {format.dateTime(e.timestamp)}
          </span>,
          <EventBadge type={e.eventType} />,
          <span className="font-mono text-xs">{e.userId}</span>,
          <span className="font-mono text-xs text-muted">
            {JSON.stringify(e.metadata)}
          </span>,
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
