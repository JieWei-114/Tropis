import { useTranslation } from 'react-i18next';

export function PageFallback() {
  const { t } = useTranslation();
  return (
    <div
      className="flex min-h-[40vh] flex-col items-center justify-center gap-3 text-[13px] text-muted"
      role="status"
      aria-live="polite"
    >
      <span
        className="h-7 w-7 animate-spinner rounded-full border-[3px] border-primary/25 border-t-primary"
        aria-hidden="true"
      />
      {t('common.loading')}
    </div>
  );
}
