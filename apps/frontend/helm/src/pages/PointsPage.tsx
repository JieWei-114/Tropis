import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Coins } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Page, Section } from '../components/Page';
import { QueryState, SkeletonRows } from '../features/errors';
import {
  AccountCard,
  Balance,
  EntryList,
  PeopleList,
  PeopleSearch,
  usePeople,
  usePerson,
  usePointsAccount,
  usePointsEntries,
  usePointsView,
} from '../features/points';
import { Seo } from '../features/seo';
import type { User } from '../lib/api';
import { cn } from '../lib/utils';

function People(props: { chosen: string; onChoose: (userId: string) => void }) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const people = usePeople(search);
  return (
    <div className="flex flex-col gap-3">
      <h2 className="text-base font-semibold text-heading">
        {t('points.people.title')}
      </h2>
      <PeopleSearch onSearch={setSearch} />
      <QueryState
        query={people}
        skeleton={<SkeletonRows rows={8} />}
        isEmpty={(users) => users.length === 0}
        empty={t('points.people.empty')}
      >
        {(users) => <PeopleList users={users} {...props} />}
      </QueryState>
    </div>
  );
}

function Account(props: {
  user: User;
  day: string;
  onDay: (day: string) => void;
}) {
  const { user, day } = props;
  const account = usePointsAccount(user.id, day);
  return (
    <AccountCard
      {...props}
      balance={
        <QueryState
          query={account}
          skeleton={
            <div className="h-20 w-48 animate-pulse rounded-lg bg-raised" />
          }
        >
          {(a) => <Balance account={a} day={day} />}
        </QueryState>
      }
    />
  );
}

function History({ user }: { user: User }) {
  const { t } = useTranslation();
  const query = usePointsEntries(user.id);
  const entries = query.data?.pages.flatMap((page) => page.entries);
  return (
    <Section
      title={t('points.history.title')}
      intro={t('points.history.intro')}
    >
      <QueryState
        query={{ ...query, data: entries }}
        skeleton={<SkeletonRows rows={6} />}
        isEmpty={(rows) => rows.length === 0}
        empty={t('points.account.none')}
      >
        {(rows) => <EntryList user={user} entries={rows} />}
      </QueryState>
      {query.hasNextPage && !query.isFetchNextPageError && (
        <div className="mt-4 flex justify-center">
          <Button
            variant="outline"
            busy={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            {query.isFetchingNextPage
              ? t('common.loading')
              : t('points.history.more')}
          </Button>
        </div>
      )}
    </Section>
  );
}

export function PointsPage() {
  const { t } = useTranslation();
  const [view, setView] = usePointsView();
  const person = usePerson(view.user);

  return (
    <Page title={t('points.title')} intro={t('points.intro')}>
      <Seo title={t('points.title')} noindex />
      <div className="grid grid-cols-[17rem_minmax(0,1fr)] items-start gap-10 max-rail:grid-cols-1 max-rail:gap-6">
        {/* Beside the ledger where there is room; else one after the other. */}
        <div className={cn(view.user && 'max-rail:hidden')}>
          <People
            chosen={view.user}
            onChoose={(user) =>
              setView({ user, day: '' }, { scrollToTop: true })
            }
          />
        </div>

        {view.user ? (
          <div className="flex min-w-0 flex-col gap-8">
            <Button
              variant="outline"
              className="self-start rail:hidden"
              onClick={() =>
                setView({ user: '', day: '' }, { scrollToTop: true })
              }
            >
              {t('points.people.change')}
            </Button>
            <QueryState query={person} skeleton={<SkeletonRows rows={8} />}>
              {(user) => (
                <>
                  <Account
                    key={user.id}
                    user={user}
                    day={view.day}
                    onDay={(day) => setView({ day }, { replace: true })}
                  />
                  <History user={user} />
                </>
              )}
            </QueryState>
          </div>
        ) : (
          <Card className="flex min-h-80 flex-col items-center justify-center gap-3 rounded-xl p-8 text-center max-rail:hidden">
            <Coins className="size-7 text-muted" aria-hidden="true" />
            <h2 className="text-base font-semibold text-heading">
              {t('points.choose.title')}
            </h2>
            <p className="max-w-90 text-ui text-pretty text-muted">
              {t('points.choose.body')}
            </p>
          </Card>
        )}
      </div>
    </Page>
  );
}
