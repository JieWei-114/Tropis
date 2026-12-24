import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * Cloudflare Turnstile, which hands out a token for the server to verify. It
 * proves nothing in the browser: a script can skip this component, but not
 * make a token. Its script must come from Cloudflare (it changes as bots do),
 * so the CSP allows that one origin, and only where a site key is configured
 * (docker/render-config.sh).
 */
const SCRIPT_URL =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

interface Turnstile {
  render(
    container: HTMLElement,
    options: {
      sitekey: string;
      action: string;
      callback: (token: string) => void;
      'expired-callback': () => void;
      'error-callback': () => boolean;
    },
  ): string;
  remove(widgetId: string): void;
}

const turnstile = () => (window as { turnstile?: Turnstile }).turnstile;

let loading: Promise<Turnstile> | undefined;

function loadTurnstile(): Promise<Turnstile> {
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = () => {
      const api = turnstile();
      if (api) resolve(api);
      else reject(new Error('Turnstile did not start'));
    };
    script.onerror = () => {
      script.remove();
      reject(new Error('Turnstile did not load'));
    };
    document.head.appendChild(script);
  }).catch((err: unknown) => {
    loading = undefined; // the next form tries again
    throw err;
  });
  return loading;
}

interface Props {
  siteKey: string;
  /** What the token is for; the server's @RequireHumanCheck names the same. */
  action: string;
  /**
   * The token, or null once it expired. A token works once: give the component
   * a new `key` after using it.
   */
  onToken: (token: string | null) => void;
}

export function HumanCheck({ siteKey, action, onToken }: Props) {
  const { t } = useTranslation();
  const container = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const report = useRef(onToken);
  useEffect(() => {
    report.current = onToken;
  });

  useEffect(() => {
    let widget: string | undefined;
    let gone = false;
    report.current(null);
    loadTurnstile().then(
      (api) => {
        if (gone || !container.current) return;
        widget = api.render(container.current, {
          sitekey: siteKey,
          action,
          callback: (token) => {
            setFailed(false);
            report.current(token);
          },
          'expired-callback': () => report.current(null),
          'error-callback': () => {
            setFailed(true);
            report.current(null);
            return true; // handled: Turnstile does not log it as uncaught
          },
        });
      },
      () => {
        if (!gone) setFailed(true);
      },
    );
    return () => {
      gone = true;
      if (widget !== undefined) turnstile()?.remove(widget);
    };
  }, [siteKey, action]);

  return (
    <div>
      <div ref={container} data-testid="human-check" />
      {failed && (
        <p role="alert" className="text-xs text-danger">
          {t('auth.humanCheckFailed')}
        </p>
      )}
    </div>
  );
}
