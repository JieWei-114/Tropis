import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { useStackHealth, SystemMap, TechStack } from '../features/ops';
import { Page } from '../components/Page';
import { useOnboarding } from '../features/onboarding';
import { useFormat } from '../lib/format';
import { addEnglish } from '../lib/i18n';
import { Seo } from '../features/seo';
import texts from '../locales/en/stack.json';

addEnglish(texts);

export function StackPage() {
  const { t } = useTranslation();
  const format = useFormat();
  const { services, forbidden, lastChecked, checkHealth } = useStackHealth();
  // Only the check someone asked for: the one every ten seconds would make
  // the button blink.
  const [checking, setChecking] = useState(false);
  const { data: onboarding } = useOnboarding();

  // Prove Temporal is actually doing work, right on its Stack row.
  const notes: Record<string, string> = {};
  if (onboarding.available) {
    const { running, completed } = onboarding.summary;
    notes.Temporal = t('ops.temporalNote', { running, completed });
  }

  return (
    <Page
      title={t('ops.title')}
      intro={t('ops.intro')}
      actions={
        <>
          {lastChecked && (
            <span className="text-xs text-muted tabular-nums">
              {t('ops.lastChecked', { time: format.time(lastChecked) })}
            </span>
          )}
          <Button
            variant="secondary"
            className="min-w-28"
            busy={checking}
            onClick={() => {
              setChecking(true);
              void checkHealth().finally(() => setChecking(false));
            }}
          >
            {checking ? t('common.checking') : t('common.refresh')}
          </Button>
        </>
      }
    >
      <Seo title={t('ops.title')} noindex />
      {forbidden && (
        <p className="rounded-md border border-border bg-card px-3 py-2 text-xs text-muted">
          {t('ops.adminOnly')}
        </p>
      )}
      <SystemMap services={services} forbidden={forbidden} notes={notes} />
      <TechStack />
    </Page>
  );
}
