import { Button } from '@/components/ui/button';
import { useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CircleAlert,
  CircleCheck,
  Info,
  TriangleAlert,
  X,
  type LucideIcon,
} from 'lucide-react';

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
    <div className="pointer-events-none fixed right-6 bottom-6 z-toast flex w-90 flex-col gap-2.5 max-md:inset-x-4 max-md:bottom-4 max-md:w-auto">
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

  const { icon: Icon, tone } = LOOKS[toast.type];
  return (
    <div
      className="pointer-events-auto flex animate-toast-in items-start gap-2.5 rounded-xl border border-border bg-card p-3 pl-3.5 shadow-[var(--shadow-pop)]"
      // An error interrupts the screen reader; anything else waits its turn.
      role={toast.type === 'error' ? 'alert' : 'status'}
    >
      <Icon
        size={17}
        aria-hidden="true"
        className={`mt-0.5 shrink-0 ${tone}`}
      />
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
        className="-my-0.5 size-7 shrink-0 rounded-md enabled:hover:bg-raised"
        onClick={dismiss}
        aria-label={t('toasts.dismiss')}
      >
        <X size={15} aria-hidden="true" />
      </Button>
    </div>
  );
}

const LOOKS: Record<ToastType, { icon: LucideIcon; tone: string }> = {
  success: { icon: CircleCheck, tone: 'text-success' },
  info: { icon: Info, tone: 'text-primary-soft' },
  warning: { icon: TriangleAlert, tone: 'text-warning' },
  error: { icon: CircleAlert, tone: 'text-danger' },
};
