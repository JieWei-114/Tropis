import { Suspense, useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ANALYTICS_EVENT_TYPES } from '@tropis/shared';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  EventExplorer,
  eventsQuery,
  LiveRateChart,
  useEvents,
  useEventView,
} from '../features/analytics';
import { ErrorBoundary, QueryState, SkeletonRows } from '../features/errors';
import { Seo } from '../features/seo';
import type { EventType } from '../lib/api';

/** Radix keeps '' for "nothing chosen", so "every type" has a value. */
const ANY = 'any';

export function EventsPage() {
  const { t } = useTranslation();
  const [filter, setFilter] = useEventView();
  const qc = useQueryClient();
  const query = useEvents(filter);
  const events = query.data?.pages.flatMap((page) => page.events);

  const { fetchNextPage, isFetchingNextPage, hasNextPage } = query;
  const more = useCallback(() => {
    if (!isFetchingNextPage) void fetchNextPage();
  }, [fetchNextPage, isFetchingNextPage]);

  return (
    <div className="mx-auto flex w-full max-w-360 flex-col gap-6 px-8 py-8 max-md:px-4">
      <Seo title={t('analytics.explorer.title')} noindex />
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-title text-heading">
            {t('analytics.explorer.title')}
          </h1>
          <p className="mt-1.5 text-ui text-muted">
            {t('analytics.explorer.subtitle')}
          </p>
        </div>
        <Button
          variant="secondary"
          disabled={query.isFetching}
          // From the first page: a refetch would read every page loaded so far.
          onClick={() => void qc.resetQueries(eventsQuery(filter))}
        >
          {t('common.refresh')}
        </Button>
      </header>

      <ErrorBoundary name="chart.rate" variant="panel">
        <Card className="rounded-xl p-5 max-md:p-3.5">
          <h2 className="mb-4 text-sm font-semibold text-body">
            {t('analytics.explorer.rate')}
          </h2>
          <Suspense
            fallback={
              <div className="h-52 animate-pulse rounded-lg bg-raised" />
            }
          >
            <LiveRateChart />
          </Suspense>
        </Card>
      </ErrorBoundary>

      <div className="flex flex-wrap items-center gap-3">
        <Select
          value={filter.type || ANY}
          onValueChange={(type) =>
            setFilter({ type: type === ANY ? '' : (type as EventType) })
          }
        >
          <SelectTrigger
            className="w-44"
            aria-label={t('analytics.explorer.type')}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>
              {t('analytics.explorer.anyType')}
            </SelectItem>
            {Object.values(ANALYTICS_EVENT_TYPES).map((type) => (
              <SelectItem key={type} value={type}>
                {type}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <form
          // A new filter in the URL (Back, a link) starts the box anew.
          key={filter.user}
          onSubmit={(e) => {
            e.preventDefault();
            const box = e.currentTarget.elements.namedItem('user');
            setFilter({ user: (box as HTMLInputElement).value.trim() });
          }}
        >
          <Input
            name="user"
            type="search"
            className="w-64"
            defaultValue={filter.user}
            aria-label={t('analytics.explorer.user')}
            placeholder={t('analytics.explorer.userPlaceholder')}
          />
        </form>
      </div>

      <QueryState
        query={{ ...query, data: events }}
        skeleton={<SkeletonRows rows={12} />}
        isEmpty={(rows) => rows.length === 0}
        empty={t('analytics.explorer.empty')}
      >
        {(rows) => (
          <EventExplorer
            events={rows}
            onMore={hasNextPage ? more : undefined}
          />
        )}
      </QueryState>
    </div>
  );
}
