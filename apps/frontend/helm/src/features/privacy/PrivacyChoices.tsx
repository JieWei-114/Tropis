import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ConsentChoice } from '@tropis/sdk/tracking';
import { Button } from '@/components/ui/button';
import { trackingConsent } from '../../lib/tracking';
import { useTrackingConsent } from '../../lib/useTrackingConsent';

/**
 * Asks whether usage may be recorded, and keeps a way back to the question.
 *
 * Both answers are the same button, side by side: consent counts only when
 * refusing is as easy as agreeing, and withdrawing as easy as giving. It asks
 * once, never blocks the page, and does not ask someone whose browser already
 * says no for them. It sticks to the bottom of the window but takes its own
 * room at the end of the page, so what it covers can be scrolled clear.
 */
export function PrivacyChoices() {
  const { t } = useTranslation();
  const { choice, refusedByBrowser } = useTrackingConsent();
  const [reopened, setReopened] = useState(false);
  const open = reopened || (choice === null && !refusedByBrowser);

  const answer = (next: ConsentChoice) => {
    trackingConsent.choose(next);
    setReopened(false);
  };

  return (
    <>
      <footer className="px-8 pb-5 text-center max-md:px-4">
        <Button
          type="button"
          variant="link"
          size="none"
          className="px-2 py-1.5 text-xs underline underline-offset-2"
          onClick={() => setReopened(true)}
        >
          {t('privacy.open')}
        </Button>
      </footer>
      {open && (
        <section
          aria-label={t('privacy.region')}
          className="sticky bottom-4 z-banner mx-auto mb-4 flex w-[calc(100%-2rem)] max-w-160 flex-col gap-3 rounded-xl border border-border bg-card p-5 shadow-[var(--shadow-pop)]"
        >
          <h2 className="text-sm font-semibold text-heading">
            {t('privacy.title')}
          </h2>
          <p className="text-ui text-body">
            {refusedByBrowser ? t('privacy.browserRefuses') : t('privacy.body')}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {refusedByBrowser ? (
              <Button variant="outline" onClick={() => setReopened(false)}>
                {t('privacy.close')}
              </Button>
            ) : (
              <>
                <Button variant="outline" onClick={() => answer('denied')}>
                  {t('privacy.decline')}
                </Button>
                <Button variant="outline" onClick={() => answer('granted')}>
                  {t('privacy.allow')}
                </Button>
                {choice && (
                  <span className="text-xs text-muted">
                    {t(`privacy.current.${choice}`)}
                  </span>
                )}
              </>
            )}
          </div>
        </section>
      )}
    </>
  );
}
