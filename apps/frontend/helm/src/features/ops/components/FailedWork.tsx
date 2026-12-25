import { useEffect, useRef, type ReactNode } from 'react';
import { CircleCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DeadJobs, DeadMessage, DeadMessages } from '../../../lib/api';
import {
  MAX_AT_ONCE,
  useRunJobsAgain,
  useSendMessagesAgain,
} from '../api/failed';
import { FailedGroup } from './FailedGroup';

/** The items by what they have in common, in the order they came. */
function grouped<T>(items: readonly T[], keyOf: (item: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups.values()];
}

/** What is said where nothing failed. */
export function NothingFailed({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2">
      <CircleCheck className="size-4 text-success" aria-hidden="true" />
      {children}
    </span>
  );
}

/**
 * The groups below each other. What was sent leaves the list and takes its
 * button along; the focus stays here instead of going to the top of the page.
 */
function Groups({ more, children }: { more: boolean; children: ReactNode }) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const inside = useRef(false);
  useEffect(() => {
    if (inside.current && document.activeElement === document.body) {
      box.current?.focus({ preventScroll: true });
    }
  });
  return (
    <div
      ref={box}
      tabIndex={-1}
      className="flex flex-col gap-4 outline-none"
      onFocus={() => (inside.current = true)}
      onBlur={(e) => {
        // Without a next element the button went away, or the page did.
        if (e.relatedTarget) inside.current = false;
      }}
    >
      {children}
      {more && (
        <p className="text-xs text-muted">
          {t('ops.failed.more', { count: MAX_AT_ONCE })}
        </p>
      )}
    </div>
  );
}

/** Messages by who gave them up. */
export function DeadMessageGroups({ messages, more }: DeadMessages) {
  const { t } = useTranslation();
  const send = useSendMessagesAgain();
  const now = send.isPending ? send.variables : undefined;
  const why = ({ reason, attempts }: DeadMessage) => {
    if (reason === 'poison') return t('ops.messages.poison');
    if (reason !== 'exhausted') return t('ops.messages.crashed');
    return attempts > 0
      ? t('ops.failed.tried', { count: attempts })
      : t('ops.messages.exhausted');
  };
  return (
    <Groups more={more}>
      {grouped(messages, (m) => `${m.topic}/${m.subscription}`).map((group) => {
        const { topic, subscription } = group[0];
        const here = now?.topic === topic && now.subscription === subscription;
        return (
          <FailedGroup
            key={`${topic}/${subscription}`}
            title={subscription || t('ops.messages.unknown')}
            about={
              subscription
                ? t('ops.messages.from', { topic })
                : t('ops.messages.unknownAbout', { topic })
            }
            items={group.map((m) => ({
              ...m,
              title: m.eventType || m.eventId || m.id,
              reason: why(m),
              reference: m.eventId,
            }))}
            busy={send.isPending}
            sending={here ? now.id : undefined}
            sendingAll={here && !now.id}
            onSend={(id) => send.mutate({ topic, subscription, id })}
            onSendAll={
              // Nobody in particular gave these up: one at a time.
              subscription
                ? () =>
                    send.mutate({ topic, subscription, count: group.length })
                : undefined
            }
          />
        );
      })}
    </Groups>
  );
}

/** Jobs by the queue they ran on. */
export function DeadJobGroups({ jobs, more }: DeadJobs) {
  const { t } = useTranslation();
  const run = useRunJobsAgain();
  const now = run.isPending ? run.variables : [];
  return (
    <Groups more={more}>
      {grouped(jobs, (job) => job.queue).map((group) => {
        const ids = group.map((job) => job.id);
        const all = now.length > 1 && ids.includes(now[0]);
        return (
          <FailedGroup
            key={group[0].queue}
            title={group[0].queue}
            about={t('ops.jobs.queue')}
            items={group.map((job) => ({
              ...job,
              title: job.name,
              reference: job.id,
              reason:
                job.attempts > 0
                  ? t('ops.failed.tried', { count: job.attempts })
                  : t('ops.messages.exhausted'),
              error: job.failReason,
            }))}
            busy={run.isPending}
            sending={now.length === 1 ? now[0] : undefined}
            sendingAll={all}
            onSend={(id) => run.mutate([id])}
            onSendAll={() => run.mutate(ids)}
          />
        );
      })}
    </Groups>
  );
}
