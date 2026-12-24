import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { VirtualRows } from '../../../components/VirtualRows';
import type { AnalyticsEvent } from '../../../lib/api';
import { useFormat } from '../../../lib/format';
import { EventBadge } from './EventBadge';
import { EventDialog } from './EventDialog';

interface Props {
  events: AnalyticsEvent[];
  /** Loads the next page; undefined when it is not to be asked for. */
  onMore?: () => void;
  /** Every matching event is in `events`. */
  done: boolean;
}

export function EventExplorer({ events, onMore, done }: Props) {
  const { t } = useTranslation();
  const format = useFormat();
  const [open, setOpen] = useState<AnalyticsEvent | null>(null);
  return (
    <>
      <VirtualRows
        label={t('analytics.explorer.title')}
        columns="7rem minmax(5.5rem, 1fr) minmax(4rem, 2fr) 8rem 1.5rem"
        phoneColumns="6.5rem minmax(0, 1fr) 1.5rem"
        phoneHides={[2, 3]}
        head={[
          t('analytics.explorer.type'),
          t('analytics.explorer.user'),
          t('analytics.explorer.metadata'),
          t('analytics.explorer.time'),
          <span className="sr-only">{t('analytics.explorer.open')}</span>,
        ]}
        rows={events}
        rowKey={(e) => e.eventId}
        cells={(e) => [
          <EventBadge type={e.eventType} />,
          <>
            <span>{e.userId}</span>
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
          // Its `after` lies over the row, so all of it can be clicked.
          <Button
            variant="plain"
            size="none"
            aria-label={`${t('analytics.explorer.open')}: ${e.userId}, ${format.dateTime(e.timestamp)}`}
            aria-haspopup="dialog"
            className="size-6 text-muted after:absolute after:inset-0 focus-visible:ring-0 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring"
            onClick={() => setOpen(e)}
          >
            <ChevronRight className="size-4" aria-hidden="true" />
          </Button>,
        ]}
        onNearEnd={onMore}
      />
      <p className="mt-2 text-xs text-muted" role="status">
        {t('analytics.explorer.loaded', {
          count: events.length,
          shown: format.number(events.length),
        })}
        {done && ` · ${t('analytics.explorer.end')}`}
        {onMore && ` · ${t('analytics.explorer.more')}`}
      </p>
      {open && <EventDialog event={open} onClose={() => setOpen(null)} />}
    </>
  );
}
