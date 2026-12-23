import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { errorMessage } from '../../lib/error';
import { ErrorBoundary } from './ErrorBoundary';

/** What this needs of a TanStack query. */
interface Query<T> {
  data: T | undefined;
  error: unknown;
  isFetching: boolean;
  refetch: () => unknown;
}

interface StateProps<T> {
  query: Query<T>;
  /** Shown while the first answer is on its way. */
  skeleton: ReactNode;
  /** Shown instead of `children` when the answer holds nothing. */
  empty?: ReactNode;
  isEmpty?: (data: T) => boolean;
  children: (data: T) => ReactNode;
}

/**
 * The four states of data from a server, decided in one place: loading,
 * failed, empty, and there. Failed is never shown as empty, or an outage
 * looks like a quiet week. A failed refetch keeps the last data on screen and
 * says it is not current.
 */
export function QueryState<T>({
  query,
  skeleton,
  empty,
  isEmpty,
  children,
}: StateProps<T>) {
  const { t } = useTranslation();
  const { data, error } = query;
  const retry = (
    <Button
      variant="outline"
      size="sm"
      disabled={query.isFetching}
      onClick={() => void query.refetch()}
    >
      {t('common.retry')}
    </Button>
  );

  if (data === undefined) {
    if (!error) {
      return (
        <div role="status">
          <span className="sr-only">{t('common.loading')}</span>
          <div aria-hidden="true">{skeleton}</div>
        </div>
      );
    }
    return (
      <div role="alert" className="flex flex-col items-start gap-2 py-4">
        <p className="text-[13px] text-danger">{t('common.loadFailed')}</p>
        <p className="text-xs text-muted">{errorMessage(error)}</p>
        {retry}
      </div>
    );
  }
  return (
    <>
      {Boolean(error) && (
        <div
          role="status"
          className="mb-3 flex flex-wrap items-center gap-2 text-xs text-warning"
        >
          {t('common.refreshFailed')} {retry}
        </div>
      )}
      {isEmpty?.(data) ? (
        <p className="py-6 text-center text-[13px] text-muted">{empty}</p>
      ) : (
        children(data)
      )}
    </>
  );
}

/** Grey blocks where rows will be. */
export function SkeletonRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className="flex animate-pulse flex-col gap-2.5">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-6 rounded-md bg-raised" />
      ))}
    </div>
  );
}

/**
 * A card with a title around one query's data. `name` is what an error in
 * rendering it is reported under; such an error stays inside the card.
 */
export function QueryPanel<T>({
  name,
  title,
  skeleton = <SkeletonRows />,
  className = '',
  ...state
}: Omit<StateProps<T>, 'skeleton'> & {
  name: string;
  title: ReactNode;
  skeleton?: ReactNode;
  className?: string;
}) {
  return (
    <ErrorBoundary name={name} variant="panel">
      <Card className={`rounded-xl p-5 max-md:p-3.5 ${className}`}>
        <h2 className="mb-4 text-sm font-semibold text-body">{title}</h2>
        <QueryState skeleton={skeleton} {...state} />
      </Card>
    </ErrorBoundary>
  );
}
