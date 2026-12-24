import { Download } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { reloadFresh } from '../../lib/appUpdate';
import { env } from '../../lib/env';
import { platform } from '../../lib/native';
import { useInstall } from './useInstall';

/** The one thing this platform's user can do to get the new version. */
function UpdateButton() {
  const { t } = useTranslation();
  const { state, install } = useInstall();
  const on = platform();

  if (on === 'web') {
    return (
      <Button className="w-full" onClick={() => void reloadFresh()}>
        {t('updates.reload')}
      </Button>
    );
  }
  if (on === 'desktop') {
    return (
      <>
        <Button
          className="w-full"
          disabled={state === 'installing'}
          onClick={() => void install()}
        >
          {state === 'installing'
            ? t('updates.installing')
            : t('updates.install')}
        </Button>
        {(state === 'none' || state === 'failed') && (
          <p role="alert" className="text-ui text-danger">
            {t(`updates.${state}`)}
          </p>
        )}
      </>
    );
  }
  // A new window leaves the web view, so the phone opens its store app.
  return env.VITE_STORE_URL ? (
    <Button asChild className="w-full">
      <a href={env.VITE_STORE_URL} target="_blank" rel="noreferrer">
        {t('updates.openStore')}
      </a>
    </Button>
  ) : (
    <p className="text-ui text-body">{t('updates.fromStore')}</p>
  );
}

/**
 * All there is to see once the server refused this version: every page would
 * only show errors. Being signed in survives the update, and it says so.
 */
export function UpdateRequired() {
  const { t } = useTranslation();
  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <Card className="flex w-full max-w-105 flex-col items-center gap-4 p-8 text-center max-md:p-6">
        <span className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/12 text-primary-soft">
          <Download size={22} aria-hidden="true" />
        </span>
        <h1 className="text-xl font-bold tracking-title text-heading">
          {t('updates.requiredTitle')}
        </h1>
        <p className="text-ui text-body">{t('updates.requiredBody')}</p>
        <UpdateButton />
        <p className="text-xs text-muted">
          {t('updates.yourVersion', {
            version: import.meta.env.VITE_APP_VERSION,
          })}
        </p>
      </Card>
    </main>
  );
}
