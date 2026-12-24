import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { checkForUpdate, platform } from '../../lib/native';
import { useInstall } from './useInstall';

/** The app may stay open for weeks, so it asks again. */
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

/**
 * Tells a desktop user that a newer version is ready. It installs only when
 * they say so, because it restarts the app they are working in. The web gets
 * its versions by itself, phones from their store.
 */
export function UpdateNotice() {
  const { t } = useTranslation();
  const { state, install } = useInstall();
  const [version, setVersion] = useState<string | null>(null);
  const [postponed, setPostponed] = useState<string | null>(null);

  useEffect(() => {
    if (platform() !== 'desktop') return;
    // Offline, or a shell older than the command: the next check may do.
    const check = () => void checkForUpdate().then(setVersion, () => undefined);
    check();
    const timer = setInterval(check, CHECK_EVERY_MS);
    return () => clearInterval(timer);
  }, []);

  if (!version || version === postponed) return null;
  return (
    <section
      aria-label={t('updates.region')}
      className="mx-auto mt-4 flex max-w-300 flex-wrap items-center gap-3 rounded-xl border border-primary/25 bg-primary/8 px-5 py-3 max-md:mx-4"
    >
      <p role="status" className="min-w-50 flex-1 text-ui text-body">
        {state === 'none' || state === 'failed'
          ? t(`updates.${state}`)
          : t('updates.ready', { version })}
      </p>
      <Button
        size="sm"
        disabled={state === 'installing'}
        onClick={() => void install()}
      >
        {state === 'installing'
          ? t('updates.installing')
          : t('updates.install')}
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setPostponed(version)}>
        {t('updates.later')}
      </Button>
    </section>
  );
}
