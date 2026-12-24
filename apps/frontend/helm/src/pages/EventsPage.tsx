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
import { Page, Section } from '../components/Page';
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
import { typing, useDraft } from '../lib/useDraft';

/** Radix keeps '' for "nothing chosen", so "every type" has a value. */
const ANY = 'any';

export function EventsPage() {
  const { t } = useTranslation();
  const [filter, setFilter] = useEventView();
  const qc = useQueryClient();
  const query = useEvents(filter);
  const events = query.data?.pages.flatMap((page) => page.events);

  const box = useDraft(filter.user);
  const showUser = (text: string) => {
    const user = text.trim();
    box.sent(user);
    setFilter({ user });
  };

  const {
    fetchNextPage,
    isFetchingNextPage,
    hasNextPage,
    isFetchNextPageError,
  } = query;
  const more = useCallback(() => {
    if (!isFetchingNextPage) void fetchNextPage();
  }, [fetchNextPage, isFetchingNextPage]);

  return (
    <Page
      title={t('analytics.explorer.title')}
      intro={t('analytics.explorer.intro')}
      actions={
        <Button
          variant="secondary"
          busy={query.isFetching}
          // From the first page: a refetch would read every page loaded so far.
          onClick={() => void qc.resetQueries(eventsQuery(filter))}
        >
          {t('common.refresh')}
        </Button>
      }
    >
      <Seo title={t('analytics.explorer.title')} noindex />

      <Section
        title={t('analytics.explorer.rate')}
        intro={t('analytics.explorer.rateIntro')}
      >
        <ErrorBoundary name="chart.rate" variant="panel">
          <Card className="rounded-xl p-5 max-md:p-3.5">
            <Suspense
              fallback={
                <div className="h-52 animate-pulse rounded-lg bg-raised" />
              }
            >
              <LiveRateChart />
            </Suspense>
          </Card>
        </ErrorBoundary>
      </Section>

      <Section
        title={t('analytics.explorer.list')}
        intro={t('analytics.explorer.listIntro')}
      >
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <Select
            value={filter.type || ANY}
            onValueChange={(type) =>
              setFilter({ type: type === ANY ? '' : (type as EventType) })
            }
          >
            <SelectTrigger
              className="w-44 max-md:w-full"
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
                  {t(`analytics.events.${type}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <form
            className="max-md:w-full"
            onSubmit={(e) => {
              e.preventDefault();
              showUser(box.text);
            }}
          >
            <Input
              name="user"
              type="search"
              className="w-64 max-md:w-full"
              maxLength={128}
              value={box.text}
              {...typing((text) => {
                box.type(text);
                // Emptied, by the button in the box as well: no filter.
                if (!text && filter.user) showUser('');
              })}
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
              done={!hasNextPage}
              // Not after a failure: it would ask again at once, for ever.
              onMore={hasNextPage && !isFetchNextPageError ? more : undefined}
            />
          )}
        </QueryState>
      </Section>
    </Page>
  );
}
