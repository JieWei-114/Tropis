import { Button } from '@/components/ui/button';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ANALYTICS_EVENT_TYPES, TRACKING_EVENTS } from '@tropis/shared';
import { fireEvent, type EventType } from '../../../lib/api';
import { tracker } from '../../../lib/tracking';
import { errorMessage } from '../../../lib/error';
import { EventBadge } from './EventBadge';

const EVENT_TYPES: { type: EventType; labelKey: string }[] = [
  {
    type: ANALYTICS_EVENT_TYPES.PAGE_VIEW,
    labelKey: 'analytics.events.pageView',
  },
  {
    type: ANALYTICS_EVENT_TYPES.BUTTON_CLICK,
    labelKey: 'analytics.events.buttonClick',
  },
  {
    type: ANALYTICS_EVENT_TYPES.API_CALL,
    labelKey: 'analytics.events.apiCall',
  },
  {
    type: ANALYTICS_EVENT_TYPES.ERROR,
    labelKey: 'analytics.events.error',
  },
  {
    type: ANALYTICS_EVENT_TYPES.PURCHASE,
    labelKey: 'analytics.events.purchase',
  },
];

const send = (type: EventType, userId: string) =>
  fireEvent(type, userId, { source: 'dashboard', ts: Date.now() });

interface Props {
  onEventFired: () => void;
}

export function FireEventPanel({ onEventFired }: Props) {
  const { t } = useTranslation();
  const [userId, setUserId] = useState('user_demo');
  const [firing, setFiring] = useState<EventType | null>(null);
  const [lastSent, setLastSent] = useState<string | null>(null);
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
    <div className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5 max-md:p-3.5">
      <h2 className="text-sm font-semibold text-body">
        {t('analytics.fireEvents')}
      </h2>

      <div className="flex flex-col gap-1.5">
        <label className="text-xs text-muted" htmlFor="fire-event-user-id">
          {t('analytics.userId')}
        </label>
        <input
          id="fire-event-user-id"
          className="rounded-md border border-border bg-input px-3 py-2 text-ui text-foreground outline-none focus:border-primary"
          value={userId}
          onChange={(e) => setUserId(e.target.value)}
          placeholder={t('analytics.userIdPlaceholder')}
        />
      </div>

      <div className="flex flex-col gap-2">
        {EVENT_TYPES.map(({ type, labelKey }) => (
          <Button
            key={type}
            variant="plain"
            size="none"
            className="justify-start rounded-lg border border-edge px-3.5 py-3.25 enabled:hover:bg-surface"
            disabled={firing !== null}
            onClick={() => {
              void handleFire(type);
            }}
          >
            <EventBadge
              type={type}
              label={firing === type ? t('analytics.sending') : t(labelKey)}
            />
          </Button>
        ))}
      </div>

      {failure && (
        <p
          role="alert"
          className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger"
        >
          {t('analytics.sendFailed')} {failure}
        </p>
      )}
      {lastSent && (
        <p className="fire-status rounded-md border border-success/25 bg-success/10 px-3 py-2 text-xs text-success">
          {t('analytics.sent')} <strong>{lastSent}</strong>
          &nbsp;→ MongoDB → Pulsar → Processor → ClickHouse
        </p>
      )}
    </div>
  );
}
