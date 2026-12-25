import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { ConfirmButton } from '../../../components/ConfirmButton';
import { useFormat } from '../../../lib/format';
import { useCan } from '../../../state/tanstack/usePermissions';

export interface FailedItem {
  id: string;
  title: string;
  /** Why it was given up, in plain words. */
  reason: string;
  /** What to look for in the logs. */
  reference: string;
  /** What the code said. */
  error: string;
  tenantId: string;
  attempts: number;
  failedAt: string | null;
}

interface Props {
  title: string;
  about: ReactNode;
  items: FailedItem[];
  /** Something is on its way: nothing else is sent meanwhile. */
  busy: boolean;
  /** The one on its way, if it is one of these. */
  sending?: string;
  sendingAll: boolean;
  onSend: (id: string) => void;
  /** Left out where they cannot be sent together. */
  onSendAll?: () => void;
}

/** What one consumer or one queue gave up, oldest first. */
export function FailedGroup({
  title,
  about,
  items,
  busy,
  sending,
  sendingAll,
  onSend,
  onSendAll,
}: Props) {
  const { t } = useTranslation();
  const format = useFormat();
  const may = useCan('ops:redrive');
  const count = items.length;
  return (
    <Card className="overflow-hidden rounded-xl">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border px-5 py-3.5 max-md:px-4">
        <div className="min-w-0">
          <h3 className="flex flex-wrap items-center gap-2 text-ui font-semibold wrap-anywhere text-heading">
            {title}
            <Badge variant="warning">
              {t('ops.failed.waiting', { count, shown: format.number(count) })}
            </Badge>
          </h3>
          <p className="mt-0.5 text-xs wrap-anywhere text-muted">{about}</p>
        </div>
        {may && onSendAll && count > 1 && (
          <ConfirmButton
            variant="outline"
            confirmLabel={t('ops.failed.allConfirm', { count })}
            pending={sendingAll}
            disabled={busy && !sendingAll}
            onConfirm={onSendAll}
          >
            {t('ops.failed.all', { count })}
          </ConfirmButton>
        )}
      </div>
      <ol className="divide-y divide-border-soft">
        {items.map((item) => (
          <li
            key={item.id}
            className="flex items-start justify-between gap-4 px-5 py-3.5 max-md:flex-col max-md:gap-2.5 max-md:px-4"
          >
            <div className="min-w-0">
              <p className="text-ui font-medium wrap-anywhere text-body">
                {item.title}
              </p>
              <p className="mt-0.5 text-ui text-pretty text-muted">
                {item.reason}
              </p>
              {item.error && (
                <p className="mt-1 font-mono text-xs wrap-anywhere text-soft">
                  {item.error}
                </p>
              )}
              <p className="mt-1 text-xs wrap-anywhere text-muted">
                {[
                  item.failedAt &&
                    t('ops.failed.since', {
                      when: format.dateTime(new Date(item.failedAt)),
                    }),
                  item.tenantId
                    ? t('ops.failed.tenant', { tenant: item.tenantId })
                    : t('ops.failed.noTenant'),
                  item.reference &&
                    t('ops.failed.reference', { id: item.reference }),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>
            {may && (
              <span className="shrink-0">
                <ConfirmButton
                  variant="outline"
                  confirmLabel={t('ops.failed.oneConfirm')}
                  pending={sending === item.id}
                  disabled={busy && sending !== item.id}
                  onConfirm={() => onSend(item.id)}
                >
                  {t('ops.failed.one')}
                </ConfirmButton>
              </span>
            )}
          </li>
        ))}
      </ol>
    </Card>
  );
}
