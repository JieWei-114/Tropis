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

/** Reads a ledger again once an entry was made in it, or may have been. */
function useEntryMade(user: Pick<User, 'id' | 'name'>) {
  const qc = useQueryClient();
  const push = useToastStore((s) => s.push);
  const { t } = useTranslation();
  const { number } = useFormat();
  const read = () =>
    qc.invalidateQueries({ queryKey: pointsKeys.person(user.id) });
  // A failure may be a lost answer to an entry that was made, or a balance
  // that someone else changed meanwhile: what is on screen shows neither.
  const onError = () => void read();
  const onSuccess = (entry: PointsEntry) => {
    push({
      type: 'success',
      title: t('points.done.title'),
      message: t('points.done.body', {
        name: user.name,
        balance: number(entry.balance),
      }),
    });
    return read();
  };
  return { onSuccess, onError };
}

/** `key` names the entry: sent twice, it still makes one. */
export function useMovePoints(user: Pick<User, 'id' | 'name'>) {
  const made = useEntryMade(user);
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
    ...made,
  });
}

export function useUndoEntry(user: Pick<User, 'id' | 'name'>) {
  const { onSuccess, onError } = useEntryMade(user);
  const push = useToastStore((s) => s.push);
  const { t } = useTranslation();
  return useMutation({
    mutationFn: (number: number) =>
      reversePointsEntry({ userId: user.id, number }),
    onSuccess,
    onError: (err) => {
      onError();
      push({
        type: 'error',
        title: t('points.undoFailed'),
        message: errorMessage(err),
      });
    },
  });
}
