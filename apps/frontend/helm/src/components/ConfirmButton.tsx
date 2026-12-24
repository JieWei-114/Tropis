import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';

/** How long an armed button waits for the second click. */
const ARMED_MS = 8000;
/** The second half of a double click comes sooner than this. */
const DOUBLE_CLICK_MS = 500;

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
 * it, the second runs it. A double click only arms it: that is one intention,
 * not two. Armed, it falls back when the focus leaves or after a few seconds,
 * so a stray click minutes later does not finish what the user walked away
 * from; running, it does nothing, so the action is not sent twice.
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
  const armedAt = useRef(0);

  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), ARMED_MS);
    return () => clearTimeout(timer);
  }, [armed]);

  return (
    <Button
      variant={armed ? 'destructive' : variant}
      size="sm"
      disabled={disabled}
      busy={pending}
      onBlur={() => setArmed(false)}
      onClick={() => {
        if (!armed) {
          armedAt.current = performance.now();
          setArmed(true);
          return;
        }
        if (performance.now() - armedAt.current < DOUBLE_CLICK_MS) return;
        setArmed(false);
        onConfirm();
      }}
    >
      {armed ? (confirmLabel ?? t('common.confirm')) : children}
    </Button>
  );
}
