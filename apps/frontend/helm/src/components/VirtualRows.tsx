import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';

interface Props<T> {
  label: string;
  /** CSS grid columns, the same for the head and every row. */
  columns: string;
  /** On a phone: narrower columns, and which of them (by index) are left out. */
  phoneColumns?: string;
  phoneHides?: readonly number[];
  head: ReactNode[];
  rows: readonly T[];
  rowKey: (row: T) => string;
  cells: (row: T) => ReactNode[];
  /** Asked for when the end comes near; leave out when there is no more. */
  onNearEnd?: () => void;
}

const ROW_PX = 40;
/** Rows drawn beyond each edge, so a fast scroll does not show a gap. */
const OVERSCAN = 12;

/**
 * A table of any length in a box that scrolls: only the rows in sight exist
 * in the page, on a spacer as tall as all of them. Ten thousand rows cost
 * what thirty do; drawn in full they would be tens of thousands of elements
 * to lay out on every change.
 *
 * Every row has the same height, which is what lets it know where row 8,000
 * is without measuring the ones before. A screen reader is told the real
 * number and position of the rows (aria-rowcount, aria-rowindex). The
 * browser's own page search finds only what is drawn: offer a filter.
 */
export function VirtualRows<T>({
  label,
  columns,
  phoneColumns = columns,
  phoneHides = [],
  head,
  rows,
  rowKey,
  cells,
  onNearEnd,
}: Props<T>) {
  // The virtualizer changes in place, which the compiler's memoization
  // would not see: the rows would stay where they were first drawn.
  'use no memo';
  const box = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line react-hooks/incompatible-library -- 'use no memo'
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => box.current,
    estimateSize: () => ROW_PX,
    overscan: OVERSCAN,
    getItemKey: (i) => rowKey(rows[i]),
    // Until the box is measured (and in jsdom, which measures nothing).
    initialRect: { width: 800, height: 480 },
  });
  const items = virtual.getVirtualItems();
  const last = items.at(-1)?.index ?? -1;
  const nearEnd = last >= rows.length - 1 - OVERSCAN;

  useEffect(() => {
    if (nearEnd) onNearEnd?.();
  }, [nearEnd, onNearEnd, rows.length]);

  const line =
    'grid grid-cols-(--columns) items-center gap-3 px-4 max-md:grid-cols-(--phone-columns)';
  const cellClass = (i: number) =>
    phoneHides.includes(i) ? 'truncate max-md:hidden' : 'truncate';
  return (
    <div
      ref={box}
      role="table"
      aria-label={label}
      aria-rowcount={onNearEnd ? -1 : rows.length + 1}
      // Nothing in it has to take focus, and a keyboard must scroll it too.
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={0}
      className="h-120 overflow-auto rounded-xl border border-border bg-card"
      style={
        {
          '--columns': columns,
          '--phone-columns': phoneColumns,
        } as CSSProperties
      }
    >
      <div role="rowgroup" className="sticky top-0 z-10 bg-surface">
        <div
          role="row"
          aria-rowindex={1}
          className={`${line} h-10 border-b border-border text-micro font-semibold tracking-caps text-muted uppercase`}
        >
          {head.map((title, i) => (
            <span role="columnheader" key={i} className={cellClass(i)}>
              {title}
            </span>
          ))}
        </div>
      </div>
      <div
        role="rowgroup"
        className="relative"
        style={{ height: virtual.getTotalSize() }}
      >
        {items.map((item) => (
          <div
            key={item.key}
            role="row"
            aria-rowindex={item.index + 2}
            className={`${line} absolute top-0 left-0 w-full border-b border-border-soft text-ui text-body hover:bg-surface`}
            style={{
              height: ROW_PX,
              transform: `translateY(${item.start}px)`,
            }}
          >
            {cells(rows[item.index]).map((cell, i) => (
              <span role="cell" key={i} className={cellClass(i)}>
                {cell}
              </span>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
