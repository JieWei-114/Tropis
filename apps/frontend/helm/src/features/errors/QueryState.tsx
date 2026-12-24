import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { errorMessage, parseApiError } from '../../lib/error';
import { ErrorBoundary } from './ErrorBoundary';

/** What this needs of a TanStack query. */
interface Query<T> {
  data: T | undefined;
  error: unknown;
  isFetching: boolean;
  refetch: () => unknown;
  /** Of a list read a page at a time: its next page failed, not the list. */
  isFetchNextPageError?: boolean;
  fetchNextPage?: () => unknown;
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
 * looks like a quiet week, and a refusal is not offered to be tried again. A
 * failed refetch keeps the last data on screen and says it is not current; a
 * failed next page says so at the end of the list.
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
  const retry = (again = query.refetch) => (
    <Button
      variant="outline"
      size="sm"
      busy={query.isFetching}
      onClick={() => void again()}
    >
      {t('common.retry')}
    </Button>
  );
  const notice = 'flex flex-wrap items-center gap-2 text-xs text-warning';

  if (data === undefined) {
    if (!error) {
      return (
        <div role="status">
          <span className="sr-only">{t('common.loading')}</span>
          <div aria-hidden="true">{skeleton}</div>
        </div>
      );
    }
    if (parseApiError(error).isAuth) {
      return (
        <p role="status" className="py-4 text-ui text-muted">
          {t('common.forbidden')}
        </p>
      );
    }
    return (
      <div role="alert" className="flex flex-col items-start gap-2 py-4">
        <p className="text-ui text-danger">{t('common.loadFailed')}</p>
        <p className="text-xs text-muted">{errorMessage(error)}</p>
        {retry()}
      </div>
    );
  }
  const failed = Boolean(error);
  const nextFailed = failed && Boolean(query.isFetchNextPageError);
  return (
    <>
      {failed && !nextFailed && (
        <div role="status" className={`mb-3 ${notice}`}>
          {t('common.refreshFailed')} {retry()}
        </div>
      )}
      {isEmpty?.(data) ? (
        <p className="py-6 text-center text-ui text-muted">{empty}</p>
      ) : (
        children(data)
      )}
      {nextFailed && (
        <div role="status" className={`mt-3 ${notice}`}>
          {t('common.moreFailed')} {retry(query.fetchNextPage)}
        </div>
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
