import { useTranslation } from 'react-i18next';
import { eventColor } from '../eventColors';

/**
 * An event type in words and its colour. The colour is a dot, not the text or
 * its ground: these colours are picked to differ from each other, and most
 * are too light to read against (WCAG AA asks 4.5:1).
 */
export function EventBadge({ type }: { type: string }) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap text-body">
      <span
        className="size-2 shrink-0 rounded-full"
        style={{ background: eventColor(type) }}
      />
      {t(`analytics.events.${type}`, { defaultValue: type })}
    </span>
  );
}
