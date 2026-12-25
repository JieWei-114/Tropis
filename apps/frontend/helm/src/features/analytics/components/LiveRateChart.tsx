import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ANALYTICS_EVENT_TYPES } from '@tropis/shared';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import { eventStream, toAnalyticsDigest } from '../../../lib/realtime';
import { useCssColors } from '../../../lib/useCssColors';
import { createRate, RATE_SECONDS } from '../rate';

const HEIGHT = 180;
const COLORS = {
  all: '--chart-main',
  errors: '--chart-errors',
  text: '--muted',
  grid: '--border-soft',
} as const;

/**
 * Events per second, from the digest pushed each second, drawn on a canvas. The other charts
 * are SVG, an element per mark the browser keeps and lays out: right for a
 * few that rarely change, and what costs the most in one redrawn every
 * second. A canvas is repainted whole and holds nothing.
 *
 * Its own chunk (EventsPage loads it lazily): uPlot serves this page only.
 */
export default function LiveRateChart() {
  const { t } = useTranslation();
  const colors = useCssColors(COLORS);
  const box = useRef<HTMLDivElement>(null);
  // Outlives a change of theme or language, which make the chart anew.
  const [rate] = useState(createRate);
  const [now, setNow] = useState<{
    all: number;
    errors: number;
    /** Seconds ago, when the pointer is on one; else it is the latest. */
    ago?: number;
  }>({ all: 0, errors: 0 });
  const { all, errors, text, grid } = colors;

  useEffect(
    () =>
      eventStream.subscribe(({ payload }) => {
        if (payload.case !== 'analyticsDigest') return;
        const { startMs, counts } = toAnalyticsDigest(payload.value);
        rate.add(
          startMs,
          Date.now(),
          Object.values(counts).reduce((sum, count) => sum + count, 0),
          counts[ANALYTICS_EVENT_TYPES.ERROR] ?? 0,
        );
      }),
    [rate],
  );

  useEffect(() => {
    const parent = box.current;
    if (!parent) return;
    const axis = {
      stroke: text,
      grid: { stroke: grid, width: 1 },
      ticks: { show: false },
    };
    const line = { width: 2, points: { show: false } };
    // What the pointer is on, else the last full second.
    const tell = ({ cursor, data: [seconds, everything, wrong] }: uPlot) => {
      const at = cursor.idx ?? seconds.length - 1;
      setNow({
        all: everything[at] ?? 0,
        errors: wrong[at] ?? 0,
        ago: cursor.idx == null ? undefined : -seconds[at],
      });
    };
    const chart = new uPlot(
      {
        width: parent.clientWidth || 600,
        height: HEIGHT,
        // Drawn by hand below: uPlot's cannot be read by a screen reader.
        legend: { show: false },
        cursor: { y: false, drag: { setScale: false } },
        hooks: { setCursor: [(u) => tell(u)] },
        scales: {
          x: { time: false, range: [-RATE_SECONDS, 0] },
          y: { range: (_u, _min, max) => [0, Math.max(5, max * 1.1)] },
        },
        axes: [
          {
            ...axis,
            space: 90, // the width of "100 s ago", and air around it
            values: (_u, ticks) =>
              ticks.map((s) =>
                s === 0
                  ? t('analytics.explorer.now')
                  : t('analytics.explorer.ago', { count: -s }),
              ),
          },
          { ...axis, size: 36 },
        ],
        series: [
          {},
          { ...line, stroke: all, fill: `${all}22` },
          { ...line, stroke: errors },
        ],
      },
      rate.read(Date.now()),
      parent,
    );
    const draw = () => {
      const data = rate.read(Date.now());
      chart.setData(data);
      tell(chart);
    };
    draw();
    const tick = setInterval(draw, 1000);
    const resize = new ResizeObserver(() =>
      chart.setSize({ width: parent.clientWidth, height: HEIGHT }),
    );
    resize.observe(parent);
    return () => {
      clearInterval(tick);
      resize.disconnect();
      chart.destroy();
    };
  }, [rate, all, errors, text, grid, t]);

  return (
    <figure className="m-0">
      <div ref={box} aria-hidden="true" />
      <figcaption className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-body">
        {(['all', 'errors'] as const).map((series) => (
          <span key={series} className="inline-flex items-center gap-1.5">
            <span
              className="h-0.5 w-3.5 rounded-full"
              style={{ background: colors[series] }}
            />
            {t(`analytics.explorer.${series}`)}
          </span>
        ))}
        <span className="ml-auto text-muted tabular-nums">
          {now.ago === undefined
            ? t('analytics.explorer.rateNow', now)
            : t('analytics.explorer.rateAgo', now)}
        </span>
      </figcaption>
    </figure>
  );
}
