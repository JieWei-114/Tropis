import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { VirtualRows } from '../../../components/VirtualRows';
import type { UserPoint } from '../../../lib/api';
import { useCssColors } from '../../../lib/useCssColors';
import { nearest, place } from '../nearest';
import { createDotLayer, type Dot, type DotLayer } from '../webglPoints';

interface Props {
  points: UserPoint[];
  /** The user whose neighbours are listed. */
  chosen: string | null;
  /** The neighbours. */
  near?: string[];
  onChoose: (user: { id: string; name: string }) => void;
}

// The two kinds stand out from the card in both themes, also for the colour-blind.
const COLORS = {
  active: '--chart-main',
  inactive: '--muted',
  chosen: '--heading',
  surface: '--card',
} as const;

/**
 * Every user as a dot, alike ones close together, drawn with WebGL
 * (webglPoints.ts). A picture is nothing to a screen reader or a keyboard,
 * and not every browser can draw it, so the same people are in a table: one
 * button away, and shown by itself without WebGL.
 */
export default function SimilarityMap({
  points,
  chosen,
  near = [],
  onChoose,
}: Props) {
  const { t } = useTranslation();
  const colors = useCssColors(COLORS);
  const canvas = useRef<HTMLCanvasElement>(null);
  const layer = useRef<DotLayer | undefined>(undefined);
  const [mode, setMode] = useState<'map' | 'table' | 'no-webgl'>('map');
  const [over, setOver] = useState<{
    point: UserPoint;
    left: number;
    top: number;
    width: number;
  } | null>(null);

  const dots = useMemo(() => {
    const close = new Set(near);
    const rank = (p: UserPoint) =>
      p.userId === chosen ? 2 : close.has(p.userId) ? 1 : 0;
    // The ones that matter are drawn last, on top.
    return [...points]
      .sort((a, b) => rank(a) - rank(b))
      .map(
        (p): Dot => ({
          x: p.x,
          y: p.y,
          color:
            rank(p) > 0
              ? colors.chosen
              : p.status === 'active'
                ? colors.active
                : colors.inactive,
          size: [10, 14, 20][rank(p)],
        }),
      );
  }, [points, chosen, near, colors]);

  useEffect(() => {
    const node = canvas.current;
    if (mode !== 'map' || !node) return;
    layer.current = createDotLayer(node);
    if (!layer.current) {
      setMode('no-webgl');
      return;
    }
    // The system may take the graphics card away (sleep, too many tabs).
    const lost = () => setMode('no-webgl');
    node.addEventListener('webglcontextlost', lost);
    return () => {
      node.removeEventListener('webglcontextlost', lost);
      layer.current?.dispose();
      layer.current = undefined;
    };
  }, [mode]);

  useEffect(() => {
    const node = canvas.current;
    if (mode !== 'map' || !node) return;
    const draw = () => layer.current?.draw(dots, colors.surface);
    draw();
    const resize = new ResizeObserver(draw);
    resize.observe(node);
    return () => resize.disconnect();
  }, [mode, dots, colors.surface]);

  const find = (e: PointerEvent<HTMLCanvasElement>) => {
    const { left, top, width, height } =
      e.currentTarget.getBoundingClientRect();
    const size = { width, height };
    const point = nearest(points, size, {
      left: e.clientX - left,
      top: e.clientY - top,
    });
    return point && { point, width, ...place(point, size) };
  };

  const table = mode !== 'map';
  return (
    <>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-160 text-xs text-muted">
          {mode === 'no-webgl' ? t('users.map.noWebgl') : t('users.map.help')}
        </p>
        {mode !== 'no-webgl' && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setOver(null);
              setMode(table ? 'map' : 'table');
            }}
          >
            {table ? t('users.map.asChart') : t('users.map.asTable')}
          </Button>
        )}
      </div>
      {table ? (
        <VirtualRows
          label={t('users.map.title')}
          columns="minmax(8rem, 1fr) 7rem 6rem 6rem 7rem"
          head={[
            t('users.table.name'),
            t('users.table.status'),
            'x',
            'y',
            t('users.table.actions'),
          ]}
          rows={points}
          rowKey={(p) => p.userId}
          cells={(p) => [
            <span title={p.name}>{p.name}</span>,
            t(`users.map.${p.status}`),
            p.x.toFixed(2),
            p.y.toFixed(2),
            <Button
              variant="outline"
              size="sm"
              onClick={() => onChoose({ id: p.userId, name: p.name })}
            >
              {t('users.table.similar')}
            </Button>,
          ]}
        />
      ) : (
        <div className="relative">
          <canvas
            ref={canvas}
            role="img"
            aria-label={t('users.map.chart', { total: points.length })}
            className={`block h-90 w-full touch-manipulation rounded-lg ${over ? 'cursor-pointer' : ''}`}
            onPointerMove={(e) => setOver(find(e))}
            onPointerLeave={() => setOver(null)}
            onPointerUp={(e) => {
              const hit = find(e);
              if (hit) {
                onChoose({ id: hit.point.userId, name: hit.point.name });
              }
            }}
          />
          {over && (
            <div
              className="pointer-events-none absolute w-max max-w-60 rounded-md border border-border bg-popover px-2 py-1 text-xs wrap-anywhere text-popover-foreground shadow-md"
              // Moved left by as much of its own width as the dot is across
              // the map, so it stays inside at both edges.
              style={{
                left: over.left,
                top: over.top - 10,
                transform: `translate(${(-100 * over.left) / over.width}%, -100%)`,
              }}
            >
              {over.point.name}
            </div>
          )}
          <div className="mt-2 flex flex-wrap gap-4 text-xs text-body">
            {(['active', 'inactive'] as const).map((status) => (
              <Key
                key={status}
                color={colors[status]}
                label={t(`users.map.${status}`)}
              />
            ))}
            {chosen && (
              <Key color={colors.chosen} label={t('users.map.shown')} />
            )}
          </div>
        </div>
      )}
    </>
  );
}

function Key({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="size-2.5 rounded-full" style={{ background: color }} />
      {label}
    </span>
  );
}
