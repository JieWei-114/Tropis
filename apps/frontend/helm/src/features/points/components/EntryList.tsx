import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmButton } from '../../../components/ConfirmButton';
import type { PointsEntry, User } from '../../../lib/api';
import { useFormat } from '../../../lib/format';
import { cn } from '../../../lib/utils';
import { useCan } from '../../../state/tanstack/usePermissions';
import { useUndoEntry } from '../api/mutations';

/** The ledger as a statement: what happened, what it changed, what was left. */
export function EntryList({
  user,
  entries,
}: {
  user: User;
  entries: PointsEntry[];
}) {
  const { t } = useTranslation();
  const format = useFormat();
  const mayWrite = useCan('points:write');
  const undo = useUndoEntry(user);

  // An undone entry loses its button, and the focus with it.
  const list = useRef<HTMLOListElement>(null);
  const undone = useRef<number | null>(null);
  useEffect(() => {
    const entry = entries.find((e) => e.number === undone.current);
    if (!entry?.undoneBy) return;
    undone.current = null;
    if (document.activeElement !== document.body) return;
    list.current
      ?.querySelector<HTMLElement>(`[data-number="${entry.number}"]`)
      ?.focus({ preventScroll: true });
  }, [entries]);

  return (
    <ol
      ref={list}
      className="divide-y divide-border-soft overflow-hidden rounded-xl border border-border bg-card"
    >
      {entries.map((entry) => (
        <li
          key={entry.number}
          data-number={entry.number}
          tabIndex={-1}
          className="flex items-start gap-4 px-5 py-3.5 max-md:gap-3 max-md:px-4"
        >
          <div className="min-w-0 flex-1">
            <p
              className={cn(
                'text-ui font-medium text-body',
                entry.undoneBy && 'text-muted line-through',
              )}
            >
              {entry.undoes
                ? t('points.history.undoes', { number: entry.undoes })
                : t(`points.reasons.${entry.reason ?? 'other'}`)}
            </p>
            {entry.note && (
              <p className="text-ui wrap-anywhere text-muted">{entry.note}</p>
            )}
            {entry.noteErased && (
              <p className="text-xs text-faint italic">
                {t('points.history.noteErased')}
              </p>
            )}
            <p className="mt-0.5 text-xs text-muted">
              <span className="tabular-nums">#{entry.number}</span>
              {entry.createdAt &&
                ` · ${format.dateTime(new Date(entry.createdAt))}`}
              {entry.undoneBy &&
                ` · ${t('points.history.undone', { number: entry.undoneBy })}`}
            </p>
          </div>

          {mayWrite && !entry.undoes && !entry.undoneBy && (
            <ConfirmButton
              variant="outline"
              confirmLabel={t('points.history.undoConfirm')}
              pending={undo.isPending && undo.variables === entry.number}
              onConfirm={() => {
                undone.current = entry.number;
                undo.mutate(entry.number);
              }}
            >
              {t('points.history.undo')}
            </ConfirmButton>
          )}

          <div className="w-28 shrink-0 text-right tabular-nums">
            <p
              className={cn(
                'text-sm font-semibold',
                entry.change < 0 ? 'text-heading' : 'text-success',
              )}
            >
              <span className="sr-only">{t('points.history.change')} </span>
              {/* The sign says it; the colour only makes it quicker to find. */}
              {entry.change < 0 ? '−' : '+'}
              {format.number(Math.abs(entry.change))}
            </p>
            <p className="text-xs text-muted">
              {t('points.history.balance', {
                balance: format.number(entry.balance),
              })}
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}
