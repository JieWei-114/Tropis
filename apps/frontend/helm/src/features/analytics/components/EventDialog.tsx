import { useTranslation } from 'react-i18next';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { AnalyticsEvent } from '../../../lib/api';
import { useFormat } from '../../../lib/format';
import { EventBadge } from './EventBadge';

/** One event in full: a row of the table cuts what does not fit. */
export function EventDialog({
  event,
  onClose,
}: {
  event: AnalyticsEvent;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const format = useFormat();
  const facts = [
    [t('analytics.explorer.user'), event.userId || '—'],
    [t('analytics.explorer.time'), format.dateTime(event.timestamp)],
    [t('analytics.explorer.id'), event.eventId],
  ];
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>
            <EventBadge type={event.eventType} />
          </DialogTitle>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-5 text-ui">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2">
            {facts.map(([name, value]) => (
              <div key={name} className="contents">
                <dt className="text-muted">{name}</dt>
                <dd className="wrap-anywhere text-body">{value}</dd>
              </div>
            ))}
          </dl>
          <div>
            <h3 className="mb-2 text-ui text-muted">
              {t('analytics.explorer.metadata')}
            </h3>
            <pre className="rounded-md border border-border bg-surface p-3 font-mono text-xs wrap-anywhere whitespace-pre-wrap text-body">
              {JSON.stringify(event.metadata, null, 2)}
            </pre>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
