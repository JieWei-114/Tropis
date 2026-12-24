import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  grantPoints,
  reversePointsEntry,
  spendPoints,
  type MovePointsPayload,
  type PointsEntry,
  type User,
} from '../../../lib/api';
import { errorMessage } from '../../../lib/error';
import { useFormat } from '../../../lib/format';
import { useToastStore } from '../../../state/zustand/toastStore';
import { pointsKeys } from './queries';

export type Direction = 'give' | 'take';

/** Shows the new state of a ledger once an entry was made in it. */
function useEntryMade(user: Pick<User, 'id' | 'name'>) {
  const qc = useQueryClient();
  const push = useToastStore((s) => s.push);
  const { t } = useTranslation();
  const { number } = useFormat();
  return (entry: PointsEntry) => {
    push({
      type: 'success',
      title: t('points.done.title'),
      message: t('points.done.body', {
        name: user.name,
        balance: number(entry.balance),
      }),
    });
    return qc.invalidateQueries({ queryKey: pointsKeys.person(user.id) });
  };
}

/** `key` is one per opened form: sent twice, it still makes one entry. */
export function useMovePoints(user: Pick<User, 'id' | 'name'>) {
  const onSuccess = useEntryMade(user);
  return useMutation({
    mutationFn: ({
      direction,
      key,
      ...body
    }: Omit<MovePointsPayload, 'userId'> & {
      direction: Direction;
      key: string;
    }) =>
      (direction === 'give' ? grantPoints : spendPoints)(
        { ...body, userId: user.id },
        key,
      ),
    onSuccess,
  });
}

export function useUndoEntry(user: Pick<User, 'id' | 'name'>) {
  const onSuccess = useEntryMade(user);
  const push = useToastStore((s) => s.push);
  const { t } = useTranslation();
  return useMutation({
    mutationFn: (number: number) =>
      reversePointsEntry({ userId: user.id, number }),
    onSuccess,
    onError: (err) =>
      push({
        type: 'error',
        title: t('points.undoFailed'),
        message: errorMessage(err),
      }),
  });
}
