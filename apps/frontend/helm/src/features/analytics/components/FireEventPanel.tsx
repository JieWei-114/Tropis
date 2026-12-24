import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ANALYTICS_EVENT_TYPES, TRACKING_EVENTS } from '@tropis/shared';
import { fireEvent, type EventType } from '../../../lib/api';
import { tracker } from '../../../lib/tracking';
import { errorMessage } from '../../../lib/error';
import { EventBadge } from './EventBadge';

const EVENT_TYPES = Object.values(ANALYTICS_EVENT_TYPES);

const send = (type: EventType, userId: string) =>
  fireEvent(type, userId, { source: 'dashboard', ts: Date.now() });

interface Props {
  onEventFired: () => void;
}

export function FireEventPanel({ onEventFired }: Props) {
  const { t } = useTranslation();
  const [userId, setUserId] = useState('user_demo');
  const [firing, setFiring] = useState<EventType | null>(null);
  const [lastSent, setLastSent] = useState<EventType | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const handleFire = async (type: EventType) => {
    setFiring(type);
    setFailure(null);
    tracker.track(TRACKING_EVENTS.BUTTON_CLICK.name, {
      label: 'Fire Event',
      eventType: type,
    });
    try {
      await send(type, userId);
      setLastSent(type);
      onEventFired();
    } catch (err) {
      setLastSent(null);
      setFailure(errorMessage(err));
    } finally {
      setFiring(null);
    }
  };

  return (
    <Card className="flex flex-col gap-4 rounded-xl p-5 max-md:p-4">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
        <div className="max-w-130">
          <h3 className="text-sm font-semibold text-heading">
            {t('analytics.test.title')}
          </h3>
          <p className="mt-0.5 text-ui text-muted">
            {t('analytics.test.help')}
          </p>
        </div>
        <div className="flex w-60 flex-col gap-1.25 max-md:w-full">
          <Label htmlFor="fire-event-user-id">{t('analytics.userId')}</Label>
          <Input
            id="fire-event-user-id"
            value={userId}
            onChange={(e) => setUserId(e.target.value)}
            placeholder={t('analytics.userIdPlaceholder')}
          />
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {EVENT_TYPES.map((type) => (
          <Button
            key={type}
            variant="outline"
            className="max-md:flex-auto"
            aria-busy={firing === type || undefined}
            disabled={firing !== null}
            onClick={() => {
              void handleFire(type);
            }}
          >
            <EventBadge type={type} />
          </Button>
        ))}
      </div>

      {failure && (
        <p role="alert" className="text-ui text-danger">
          {t('analytics.sendFailed')} {failure}
        </p>
      )}
      {lastSent && (
        <p role="status" className="fire-status text-ui text-success">
          {t('analytics.sent', { event: t(`analytics.events.${lastSent}`) })}
        </p>
      )}
    </Card>
  );
}
