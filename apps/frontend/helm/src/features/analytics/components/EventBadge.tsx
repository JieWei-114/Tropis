import { eventColor } from '../eventColors';

/**
 * An event type and its chart colour. The colour is a dot, not the text or
 * its ground: chart colours are picked to differ from each other, and most
 * are too light to read against (WCAG AA asks 4.5:1).
 */
export function EventBadge({ type, label }: { type: string; label?: string }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium whitespace-nowrap text-body">
      <span
        className="h-2.5 w-2.5 rounded-full"
        style={{ background: eventColor(type) }}
      />
      {label ?? type}
    </span>
  );
}
