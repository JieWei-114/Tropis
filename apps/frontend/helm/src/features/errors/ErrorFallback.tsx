import { useTranslation } from 'react-i18next';
import { isChunkLoadError } from '../../lib/errorReporting';

/** What an ErrorBoundary shows in place of the tree that threw. */
export function ErrorFallback({
  error,
  variant,
  onRetry,
}: {
  error: Error;
  variant: 'page' | 'panel';
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const chunk = isChunkLoadError(error);
  const button =
    'inline-flex cursor-pointer items-center gap-1.5 rounded-[7px] border border-edge/60 bg-raised px-4 py-[7px] text-[13px] font-medium whitespace-nowrap text-soft transition-opacity hover:opacity-85';

  return (
    <div
      role="alert"
      className={
        variant === 'panel'
          ? 'flex flex-col items-start gap-2 rounded-[14px] border border-danger/30 bg-danger/10 px-4 py-3'
          : 'flex min-h-[300px] items-center justify-center p-8'
      }
    >
      <div
        className={
          variant === 'panel'
            ? 'contents'
            : 'flex max-w-[480px] flex-col items-center gap-3 rounded-[14px] border border-danger/30 bg-danger/10 px-10 py-8 text-center'
        }
      >
        <h3 className="m-0 text-base font-bold text-danger">
          {variant === 'panel'
            ? t('common.errorBoundary.panelTitle')
            : t('common.errorBoundary.title')}
        </h3>
        <p className="m-0 text-xs text-muted">
          {chunk
            ? t('common.errorBoundary.chunkMessage')
            : t('common.errorBoundary.message')}
        </p>
        {/* The raw message helps a developer; users get the text above. */}
        {import.meta.env.DEV && (
          <pre className="m-0 max-w-full rounded-md border border-border-soft bg-background px-3 py-2 font-mono text-xs break-words whitespace-pre-wrap text-muted">
            {error.message}
          </pre>
        )}
        {chunk ? (
          <button className={button} onClick={() => window.location.reload()}>
            {t('common.errorBoundary.reload')}
          </button>
        ) : (
          <button className={button} onClick={onRetry}>
            ↺ {t('common.errorBoundary.retry')}
          </button>
        )}
      </div>
    </div>
  );
}
