import { useCallback, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Page, Section } from '../components/Page';
import { ErrorBoundary, QueryState, SkeletonRows } from '../features/errors';
import {
  AuditFilters,
  AuditTable,
  daysOf,
  DeadJobGroups,
  DeadMessageGroups,
  MAX_DAYS,
  NothingFailed,
  opsKeys,
  useAudit,
  useAuditView,
  useCapability,
  useDeadJobs,
  useDeadMessages,
} from '../features/ops';
import { Seo } from '../features/seo';
import { addEnglish } from '../lib/i18n';
import texts from '../locales/en/operations.json';
import { meQuery } from '../state/tanstack/usePermissions';

addEnglish(texts);

/** Why something is not here: said, instead of asked for and refused. */
const Note = ({ children }: { children: ReactNode }) => (
  <Card className="rounded-xl px-5 py-4 text-ui text-pretty text-muted max-md:px-4">
    {children}
  </Card>
);

function MessageList() {
  const { t } = useTranslation();
  return (
    <QueryState
      query={useDeadMessages()}
      skeleton={<SkeletonRows rows={5} />}
      isEmpty={({ messages }) => messages.length === 0}
      empty={<NothingFailed>{t('ops.messages.empty')}</NothingFailed>}
    >
      {(found) => <DeadMessageGroups {...found} />}
    </QueryState>
  );
}

/** Only Pulsar can list what was given up without taking it. */
function Messages() {
  const { t } = useTranslation();
  const broker = useCapability('messaging');
  if (broker === undefined) return <SkeletonRows rows={5} />;
  if (broker?.status === 'disabled')
    return <Note>{t('ops.messages.off')}</Note>;
  if (broker?.adapter === 'kafka')
    return <Note>{t('ops.messages.kafka')}</Note>;
  return <MessageList />;
}

function Jobs() {
  const { t } = useTranslation();
  return (
    <QueryState
      query={useDeadJobs()}
      skeleton={<SkeletonRows rows={3} />}
      isEmpty={({ jobs }) => jobs.length === 0}
      empty={<NothingFailed>{t('ops.jobs.empty')}</NothingFailed>}
    >
      {(found) => <DeadJobGroups {...found} />}
    </QueryState>
  );
}

function AuditLog() {
  const { t } = useTranslation();
  const [view, setView] = useAuditView();
  const days = daysOf(view);
  const wrong =
    days < 1
      ? t('ops.audit.swapped')
      : days > MAX_DAYS
        ? t('ops.audit.tooLong', { count: MAX_DAYS })
        : '';
  const query = useAudit(view, !wrong);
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
    <>
      <AuditFilters
        view={view}
        actions={query.data?.pages[0].actions ?? []}
        onChange={(patch) => setView(patch, { replace: true })}
      />
      {wrong ? (
        <p role="alert" className="py-6 text-center text-ui text-danger">
          {wrong}
        </p>
      ) : (
        <QueryState
          query={{
            ...query,
            data: query.data?.pages.flatMap((page) => page.entries),
          }}
          skeleton={<SkeletonRows rows={12} />}
          isEmpty={(entries) => entries.length === 0}
          empty={t('ops.audit.empty')}
        >
          {(entries) => (
            <AuditTable
              entries={entries}
              done={!hasNextPage}
              // Not after a failure: it would ask again at once, for ever.
              onMore={hasNextPage && !isFetchNextPageError ? more : undefined}
            />
          )}
        </QueryState>
      )}
    </>
  );
}

/** The log is written to ClickHouse and read from there. */
function Audit() {
  const { t } = useTranslation();
  const store = useCapability('olap');
  if (store === undefined) return <SkeletonRows rows={12} />;
  if (store?.status === 'disabled') return <Note>{t('ops.audit.off')}</Note>;
  return <AuditLog />;
}

/**
 * Failed work is that of every tenant, so it is for operators of the platform;
 * an audit log is one tenant's, for its admins. Each sees their part, and is
 * told whose the other one is.
 */
function Parts({ failed, audit }: { failed: boolean; audit: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-10 max-md:gap-8">
      {failed && (
        <>
          <Section
            title={t('ops.messages.title')}
            intro={t('ops.messages.intro')}
          >
            <ErrorBoundary name="dead-messages" variant="panel">
              <Messages />
            </ErrorBoundary>
          </Section>
          <Section title={t('ops.jobs.title')} intro={t('ops.jobs.intro')}>
            <ErrorBoundary name="dead-jobs" variant="panel">
              <Jobs />
            </ErrorBoundary>
          </Section>
        </>
      )}
      {audit && (
        <Section title={t('ops.audit.title')} intro={t('ops.audit.intro')}>
          <ErrorBoundary name="audit-log" variant="panel">
            <Audit />
          </ErrorBoundary>
        </Section>
      )}
      {failed !== audit && (
        <p className="text-xs text-pretty text-muted">
          {t(
            failed
              ? 'ops.operations.auditElsewhere'
              : 'ops.operations.failedElsewhere',
          )}
        </p>
      )}
    </div>
  );
}

export function OperationsPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: opsKeys.deadMessages() });
    void qc.invalidateQueries({ queryKey: opsKeys.deadJobs() });
    // From the first page: a refetch would read every page loaded so far.
    void qc.resetQueries({ queryKey: opsKeys.audit() });
  };
  return (
    <Page
      title={t('ops.operations.title')}
      intro={t('ops.operations.intro')}
      actions={
        <Button variant="secondary" onClick={refresh}>
          {t('common.refresh')}
        </Button>
      }
    >
      <Seo title={t('ops.operations.title')} noindex />
      {/* Nothing is asked of the server before it is known who may ask: a
          refusal would go on record in the audit log. */}
      <QueryState
        query={useQuery(meQuery)}
        skeleton={<SkeletonRows rows={8} />}
      >
        {({ permissions }) => (
          <Parts
            failed={permissions.includes('ops:list')}
            audit={permissions.includes('audit:list')}
          />
        )}
      </QueryState>
    </Page>
  );
}
