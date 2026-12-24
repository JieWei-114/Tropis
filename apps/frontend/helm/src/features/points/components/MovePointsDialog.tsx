import { useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogForm,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { POINTS_REASONS, type User } from '../../../lib/api';
import { errorMessage } from '../../../lib/error';
import { useFormat } from '../../../lib/format';
import { useZodForm } from '../../../lib/forms';
import { useMovePoints, type Direction } from '../api/mutations';

const MAX_POINTS = 1_000_000;

const isWhole = (text: string) =>
  /^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= MAX_POINTS;

function makeSchema(t: TFunction, atMost: number, balance: string) {
  return z.object({
    points: z
      .string()
      .refine(isWhole, t('points.form.validation.points'))
      .refine(
        (v) => !isWhole(v) || Number(v) <= atMost,
        t('points.form.validation.enough', { balance }),
      ),
    reason: z.enum(POINTS_REASONS),
    note: z.string().max(200, t('points.form.validation.note')),
  });
}
type FormValues = z.infer<ReturnType<typeof makeSchema>>;

interface Props {
  user: User;
  direction: Direction;
  balance: number;
  onClose: () => void;
}

export function MovePointsDialog({ user, direction, balance, onClose }: Props) {
  const { t } = useTranslation();
  const { number } = useFormat();
  const move = useMovePoints(user);
  // Sent again as it was, after a lost answer, it is the same request and
  // makes no second entry. Changed, it is another one, under a key of its own:
  // the server answers a key it knows with the entry it made then.
  const sent = useRef({ form: '', key: '' });
  const give = direction === 'give';
  const schema = useMemo(
    () => makeSchema(t, give ? MAX_POINTS : balance, number(balance)),
    [t, give, balance, number],
  );
  const {
    register,
    handleSubmit,
    setValue,
    watch,
    formState: { errors },
  } = useZodForm<FormValues>(schema, {
    defaultValues: {
      points: '',
      reason: give ? 'reward' : 'purchase',
      note: '',
    },
  });
  const typed = watch('points');
  const after = isWhole(typed)
    ? balance + (give ? Number(typed) : -Number(typed))
    : null;

  const onSubmit = ({ points, reason, note }: FormValues) => {
    const form = JSON.stringify([Number(points), reason, note]);
    if (sent.current.form !== form) {
      sent.current = { form, key: crypto.randomUUID() };
    }
    const { key } = sent.current;
    move.mutate(
      { direction, key, points: Number(points), reason, note },
      { onSuccess: onClose },
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !move.isPending && onClose()}>
      <DialogContent busy={move.isPending}>
        <DialogHeader>
          <DialogTitle>
            {t(give ? 'points.form.giveTitle' : 'points.form.takeTitle', {
              name: user.name,
            })}
          </DialogTitle>
        </DialogHeader>
        <DialogForm onSubmit={(e) => void handleSubmit(onSubmit)(e)}>
          {move.error && (
            <p
              role="alert"
              className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger"
            >
              {errorMessage(move.error)}
            </p>
          )}
          <div className="flex gap-3.5 max-md:flex-col max-md:gap-4">
            <div className="flex flex-1 flex-col gap-1.25">
              <Label htmlFor="points-amount">{t('points.form.points')}</Label>
              <Input
                id="points-amount"
                inputMode="numeric"
                autoComplete="off"
                aria-invalid={errors.points ? true : undefined}
                aria-describedby="points-amount-hint"
                {...register('points')}
              />
              <p
                id="points-amount-hint"
                role={errors.points ? 'alert' : undefined}
                className={
                  errors.points ? 'text-xs text-danger' : 'text-xs text-muted'
                }
              >
                {errors.points?.message ??
                  t('points.form.after', {
                    balance: number(
                      after !== null && after >= 0 ? after : balance,
                    ),
                  })}
              </p>
            </div>
            <div className="flex flex-1 flex-col gap-1.25">
              <Label htmlFor="points-reason">{t('points.form.reason')}</Label>
              <Select
                value={watch('reason')}
                onValueChange={(v) =>
                  setValue('reason', v as FormValues['reason'])
                }
              >
                <SelectTrigger id="points-reason">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {POINTS_REASONS.map((reason) => (
                    <SelectItem key={reason} value={reason}>
                      {t(`points.reasons.${reason}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="flex flex-col gap-1.25">
            <Label htmlFor="points-note">{t('points.form.note')}</Label>
            <Input
              id="points-note"
              autoComplete="off"
              aria-invalid={errors.note ? true : undefined}
              aria-describedby="points-note-hint"
              {...register('note')}
            />
            <DialogDescription
              id="points-note-hint"
              role={errors.note ? 'alert' : undefined}
              className={
                errors.note ? 'text-xs text-danger' : 'text-xs text-muted'
              }
            >
              {errors.note?.message ?? t('points.form.noteHint')}
            </DialogDescription>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={move.isPending}
              onClick={onClose}
            >
              {t('common.cancel')}
            </Button>
            <Button type="submit" busy={move.isPending}>
              {move.isPending
                ? t('common.saving')
                : t(give ? 'points.form.give' : 'points.form.take')}
            </Button>
          </DialogFooter>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}
