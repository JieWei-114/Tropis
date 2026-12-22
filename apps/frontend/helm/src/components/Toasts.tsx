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
    <div className="pointer-events-none fixed right-6 bottom-6 z-[9999] flex flex-col gap-2.5">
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
      className={`pointer-events-auto flex max-w-[380px] min-w-[280px] animate-toast-in items-start gap-2.5 rounded-[10px] border p-3 backdrop-blur-md ${TYPE_CLASSES[toast.type]}`}
      // An error interrupts the screen reader; anything else waits its turn.
      role={toast.type === 'error' ? 'alert' : 'status'}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[13px] font-semibold text-foreground">
          {toast.title}
        </span>
        {toast.message && (
          <span className="text-xs break-words text-body">{toast.message}</span>
        )}
      </div>
      <button
        type="button"
        className="shrink-0 cursor-pointer border-none bg-transparent px-0.5 text-xs leading-none text-muted hover:text-foreground"
        onClick={dismiss}
        aria-label={t('toasts.dismiss')}
      >
        ×
      </button>
    </div>
  );
}

const TYPE_CLASSES: Record<ToastType, string> = {
  success: 'border-success/25 bg-success/10',
  info: 'border-primary/25 bg-primary/10',
  warning: 'border-warning/25 bg-warning/10',
  error: 'border-danger/25 bg-danger/10',
};
