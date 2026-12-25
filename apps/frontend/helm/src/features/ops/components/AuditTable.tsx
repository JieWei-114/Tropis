import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { VirtualRows } from '../../../components/VirtualRows';
import type { AuditEntry } from '../../../lib/api';
import { useFormat } from '../../../lib/format';
import { actionLabel } from '../actionLabel';

function Result({ outcome }: Pick<AuditEntry, 'outcome'>) {
  const { t } = useTranslation();
  return outcome === 'error' ? (
    // Without its tint: on a dark row the red would be too faint to read.
    <Badge variant="destructive" className="bg-transparent">
      {t('ops.audit.error')}
    </Badge>
  ) : (
    <Badge variant="success">{t('ops.audit.success')}</Badge>
  );
}

/** Whoever is behind an entry, by the best name there is. */
function useWho() {
  const { t } = useTranslation();
  return (e: AuditEntry) =>
    e.actorName || e.actorUserId || e.caller || t('ops.audit.nobody');
}

/** One entry in full: a row of the table cuts what does not fit. */
function EntryDialog({
  entry: e,
  onClose,
}: {
  entry: AuditEntry;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const format = useFormat();
  const who = useWho();
  const facts = [
    [t('ops.audit.who'), who(e)],
    [t('ops.audit.whoId'), e.actorName && e.actorUserId],
    [t('ops.audit.caller'), e.actorUserId && e.caller],
    [t('ops.audit.target'), e.targetName || e.target],
    [t('ops.audit.targetId'), e.targetName && e.target],
    [t('ops.audit.time'), e.at && format.dateTime(new Date(e.at))],
    [t('ops.audit.why'), e.error],
    [t('ops.audit.recordedAs'), e.action],
    [t('ops.audit.trace'), e.traceId],
  ].filter(([, value]) => value);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            {actionLabel(t, e.action)} <Result outcome={e.outcome} />
          </DialogTitle>
        </DialogHeader>
        <dl className="grid min-h-0 grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 overflow-y-auto p-5 text-ui">
          {facts.map(([name, value]) => (
            <div key={name} className="contents">
              <dt className="text-muted">{name}</dt>
              <dd className="wrap-anywhere text-body">{value}</dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}

interface Props {
  entries: AuditEntry[];
  /** Loads the next page; undefined when it is not to be asked for. */
  onMore?: () => void;
  /** Every matching entry is in `entries`. */
  done: boolean;
}

export function AuditTable({ entries, onMore, done }: Props) {
  const { t } = useTranslation();
  const format = useFormat();
  const who = useWho();
  const [open, setOpen] = useState<AuditEntry | null>(null);
  const when = (e: AuditEntry) => (e.at ? format.dateTime(new Date(e.at)) : '');
  return (
    <>
      <VirtualRows
        label={t('ops.audit.title')}
        columns="minmax(0, 1.3fr) minmax(0, 1fr) minmax(0, 1fr) 9rem 5.5rem 1.5rem"
        phoneColumns="minmax(0, 1fr) auto 1.5rem"
        phoneHides={[1, 2, 3]}
        head={[
          t('ops.audit.action'),
          t('ops.audit.who'),
          t('ops.audit.target'),
          t('ops.audit.time'),
          t('ops.audit.result'),
          <span className="sr-only">{t('ops.audit.open')}</span>,
        ]}
        rows={entries}
        rowKey={(e) => e.id}
        cells={(e) => [
          <>
            <span>{actionLabel(t, e.action)}</span>
            {/* A phone has no room for columns of their own. */}
            <span className="block truncate text-micro leading-tight text-muted tabular-nums md:hidden">
              {who(e)} · {when(e)}
            </span>
          </>,
          who(e),
          <span className="text-muted">{e.targetName || e.target || '—'}</span>,
          <time
            className="text-xs text-muted tabular-nums"
            dateTime={e.at ?? undefined}
          >
            {when(e)}
          </time>,
          <Result outcome={e.outcome} />,
          // Its `after` lies over the row, so all of it can be clicked.
          <Button
            variant="plain"
            size="none"
            aria-label={`${t('ops.audit.open')}: ${actionLabel(t, e.action)}, ${who(e)}, ${when(e)}`}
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
        {t('ops.audit.loaded', {
          count: entries.length,
          shown: format.number(entries.length),
        })}
        {done && ` · ${t('ops.audit.end')}`}
        {onMore && ` · ${t('ops.audit.more')}`}
      </p>
      {open && <EntryDialog entry={open} onClose={() => setOpen(null)} />}
    </>
  );
}
