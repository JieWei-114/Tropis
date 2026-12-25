/**
 * OPS FEATURE — the audit log of the signed-in admin's tenant.
 */
import {
  infiniteQueryOptions,
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
} from '@tanstack/react-query';
import { getUser, listAuditEntries, searchUsers } from '../../../lib/api';
import type { AuditView } from '../useAuditView';
import { opsKeys } from './keys';

const PAGE = 100;
const MATCHES = 5;

/** From the start of the first day to the end of the last, in local time. */
function periodOf({ from, to }: AuditView): { from: Date; to: Date } {
  const end = new Date(`${to}T00:00:00`);
  end.setDate(end.getDate() + 1);
  return { from: new Date(`${from}T00:00:00`), to: end };
}

export const auditQuery = (view: AuditView) =>
  infiniteQueryOptions({
    queryKey: [...opsKeys.audit(), view],
    queryFn: ({ pageParam, signal }) =>
      listAuditEntries(
        {
          ...periodOf(view),
          actorUserId: view.who,
          action: view.action,
          outcome: view.result || undefined,
          pageSize: PAGE,
          pageToken: pageParam,
        },
        { signal },
      ),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextPageToken || undefined,
  });

export const useAudit = (view: AuditView, enabled: boolean) =>
  useInfiniteQuery({ ...auditQuery(view), enabled });

export const usePeopleNamed = (text: string) =>
  useQuery({
    queryKey: [...opsKeys.audit(), 'people', text],
    queryFn: ({ signal }) => searchUsers(text, MATCHES, { signal }),
    enabled: text !== '',
    placeholderData: keepPreviousData, // no blink while typing
  });

/** The name of the person filtered by; undefined for one who is gone. */
export const useNameOf = (userId: string) =>
  useQuery({
    queryKey: [...opsKeys.audit(), 'person', userId],
    queryFn: ({ signal }) => getUser(userId, { signal }),
    enabled: userId !== '',
  }).data?.name;
