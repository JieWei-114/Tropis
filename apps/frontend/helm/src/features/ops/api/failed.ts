/**
 * OPS FEATURE — work that failed for good, of every tenant: messages no
 * consumer could handle and background jobs that spent their attempts.
 */
import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  listDeadJobs,
  listDeadMessages,
  redriveJob,
  redriveMessages,
  type RedriveMessagesPayload,
} from '../../../lib/api';
import { errorMessage, parseApiError } from '../../../lib/error';
import { useToastStore } from '../../../state/zustand/toastStore';
import { opsKeys } from './keys';

/** The most one call lists, and sends again. */
export const MAX_AT_ONCE = 100;

export const deadMessagesQuery = queryOptions({
  queryKey: opsKeys.deadMessages(),
  queryFn: ({ signal }) =>
    listDeadMessages({ pageSize: MAX_AT_ONCE }, { signal }),
  // The broker lets one reader in at a time: not again for each look at the
  // tab, nor by itself after the seconds a refusal took.
  refetchOnWindowFocus: false,
  retry: false,
});

export const deadJobsQuery = queryOptions({
  queryKey: opsKeys.deadJobs(),
  queryFn: ({ signal }) => listDeadJobs({ pageSize: MAX_AT_ONCE }, { signal }),
});

export const useDeadMessages = () => useQuery(deadMessagesQuery);
export const useDeadJobs = () => useQuery(deadJobsQuery);

/** One list's "send again": `act` answers how many it sent. */
function useAgain<T>(
  queryKey: readonly string[],
  act: (what: T) => Promise<number>,
) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const push = useToastStore((s) => s.push);
  return useMutation({
    mutationFn: act,
    onSuccess: (count) =>
      push(
        count > 0
          ? {
              type: 'success',
              title: t('ops.failed.sent', { count }),
              message: t('ops.failed.sentBody'),
            }
          : {
              type: 'info',
              title: t('ops.failed.gone'),
              message: t('ops.failed.goneBody'),
            },
      ),
    onError: (err) =>
      push({
        type: 'error',
        title: t('ops.failed.notSent'),
        message: errorMessage(err),
      }),
    // After a failure too: some of several may have gone.
    onSettled: () => qc.invalidateQueries({ queryKey }),
  });
}

export const useSendMessagesAgain = () =>
  useAgain(opsKeys.deadMessages(), (what: RedriveMessagesPayload) =>
    redriveMessages(what),
  );

export const useRunJobsAgain = () =>
  useAgain(opsKeys.deadJobs(), async (ids: string[]) => {
    let count = 0;
    for (const id of ids) {
      try {
        await redriveJob(id);
        count += 1;
      } catch (err) {
        // Somebody else ran it meanwhile; the others are still to do.
        if (parseApiError(err).code !== 'NOT_FOUND') throw err;
      }
    }
    return count;
  });
