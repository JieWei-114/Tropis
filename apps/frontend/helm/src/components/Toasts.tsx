import { Button } from '@/components/ui/button';
import { useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';

type ToastType = 'success' | 'info' | 'warning' | 'error';

interface Toast {
  id: string;
  title: string;
  message?: string;
  type: ToastType;
}

interface Props {
  toasts: Toast[];
  onDismiss: (id: string) => void;
}

export function Toasts({ toasts, onDismiss }: Props) {
  if (toasts.length === 0) return null;
  return (
    <div className="pointer-events-none fixed right-6 bottom-6 z-toast flex flex-col gap-2.5">
      {toasts.map((t) => (
        <ToastItem key={t.id} toast={t} onDismiss={onDismiss} />
      ))}
    </div>
  );
}

function ToastItem({
  toast,
  onDismiss,
}: {
  toast: Toast;
  onDismiss: (id: string) => void;
}) {
  const { t } = useTranslation();
  const dismiss = useCallback(() => onDismiss(toast.id), [toast.id, onDismiss]);

  useEffect(() => {
    const timer = setTimeout(dismiss, 4500);
    return () => clearTimeout(timer);
  }, [dismiss]);

  return (
    <div
      className={`pointer-events-auto flex max-w-95 min-w-70 animate-toast-in items-start gap-2.5 rounded-xl border p-3 backdrop-blur-md ${TYPE_CLASSES[toast.type]}`}
      // An error interrupts the screen reader; anything else waits its turn.
      role={toast.type === 'error' ? 'alert' : 'status'}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-ui font-semibold text-foreground">
          {toast.title}
        </span>
        {toast.message && (
          <span className="text-xs break-words text-body">{toast.message}</span>
        )}
      </div>
      <Button
        type="button"
        variant="link"
        size="none"
        className="shrink-0 px-0.5 text-xs leading-none"
        onClick={dismiss}
        aria-label={t('toasts.dismiss')}
      >
        ×
      </Button>
    </div>
  );
}

const TYPE_CLASSES: Record<ToastType, string> = {
  success: 'border-success/25 bg-success/10',
  info: 'border-primary/25 bg-primary/10',
  warning: 'border-warning/25 bg-warning/10',
  error: 'border-danger/25 bg-danger/10',
};
