import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { PointsAccount, User } from '../../../lib/api';
import { useFormat } from '../../../lib/format';
import { Can } from '../../../state/Can';
import type { Direction } from '../api/mutations';
import { usePointsAccount } from '../api/queries';
import { MovePointsDialog } from './MovePointsDialog';

/** Today as an <input type="date"> writes it, in the viewer's time zone. */
function today(): string {
  const now = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/** The figure itself: now, or at the end of `day`. */
export function Balance({
  account: a,
  day,
}: {
  account: PointsAccount;
  day: string;
}) {
  const { t } = useTranslation();
  const format = useFormat();
  return (
    <div aria-live="polite">
      <p className="text-ui text-muted">
        {day
          ? t('points.account.then', { day: format.day(day) })
          : t('points.account.now')}
      </p>
      <p className="flex items-baseline gap-2">
        <span className="text-figure font-bold tracking-title text-heading tabular-nums">
          {format.number(a.balance)}
        </span>
        <span className="text-ui text-muted">{t('points.account.unit')}</span>
      </p>
      {a.lastEntryAt && (
        <p className="text-xs text-muted">
          {t('points.account.summary', {
            count: a.entryCount,
            when: format.dateTime(new Date(a.lastEntryAt)),
          })}
        </p>
      )}
    </div>
  );
}

/** What one person has, and the ways to change it. */
export function AccountCard({
  user,
  day,
  onDay,
  balance,
}: {
  user: User;
  /** YYYY-MM-DD, or '' for now. */
  day: string;
  onDay: (day: string) => void;
  /** Its Balance, or why it is not there yet. */
  balance: ReactNode;
}) {
  const { t } = useTranslation();
  const now = usePointsAccount(user.id);
  const [direction, setDirection] = useState<Direction | null>(null);

  return (
    <Card className="flex flex-col gap-5 rounded-xl p-6 max-md:p-4">
      <div>
        <h2 className="text-lg font-semibold wrap-anywhere text-heading">
          {user.name}
        </h2>
        <p className="text-ui break-all text-muted">{user.email}</p>
      </div>

      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-5">
        <div>{balance}</div>
        <Can perm="points:write">
          <div className="flex flex-wrap gap-2.5">
            <Button
              // The form says what they will have, so it needs what they have.
              disabled={!now.data}
              onClick={() => setDirection('give')}
            >
              {t('points.account.give')}
            </Button>
            <Button
              variant="outline"
              disabled={!now.data?.balance}
              onClick={() => setDirection('take')}
            >
              {t('points.account.take')}
            </Button>
          </div>
        </Can>
      </div>

      <div className="flex flex-wrap items-center gap-3 border-t border-border-soft pt-4">
        <Label htmlFor="points-day" className="font-normal text-muted">
          {t('points.account.lookBack')}
        </Label>
        <Input
          id="points-day"
          type="date"
          className="w-40"
          max={today()}
          value={day}
          onChange={(e) => onDay(e.target.value)}
        />
        {day && (
          <Button variant="link" size="none" onClick={() => onDay('')}>
            <span className="text-ui underline underline-offset-3">
              {t('points.account.today')}
            </span>
          </Button>
        )}
      </div>

      {direction && now.data && (
        <MovePointsDialog
          user={user}
          direction={direction}
          balance={now.data.balance}
          onClose={() => setDirection(null)}
        />
      )}
    </Card>
  );
}
