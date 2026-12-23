import {
  useEffect,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';

/** How long an armed button waits for the second click. */
const ARMED_MS = 3000;

interface Props {
  /** Label at rest. */
  children: ReactNode;
  /** Label while armed; "Confirm" by default. */
  confirmLabel?: ReactNode;
  onConfirm: () => void;
  /** The action is running: no second submit. */
  pending?: boolean;
  disabled?: boolean;
  variant?: ComponentProps<typeof Button>['variant'];
}

/**
 * Two clicks for a destructive action, the same everywhere: the first arms
 * it, the second runs it. Armed, it falls back after a few seconds, so a
 * stray click minutes later does not finish what the user walked away from;
 * running, it is disabled, so a double click does not send the action twice.
 */
export function ConfirmButton({
  children,
  confirmLabel,
  onConfirm,
  pending = false,
  disabled = false,
  variant = 'destructive-outline',
}: Props) {
  const { t } = useTranslation();
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), ARMED_MS);
    return () => clearTimeout(timer);
  }, [armed]);

  return (
    <Button
      variant={armed ? 'destructive' : variant}
      size="sm"
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      onClick={() => {
        if (!armed) {
          setArmed(true);
          return;
        }
        setArmed(false);
        onConfirm();
      }}
    >
      {armed ? (confirmLabel ?? t('common.confirm')) : children}
    </Button>
  );
}
