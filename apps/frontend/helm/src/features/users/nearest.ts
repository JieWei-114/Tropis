import type { UserPoint } from '../../lib/api';
import { INSET_PX } from './webglPoints';

/** Where a point is in a chart of this size, in CSS pixels. */
export function place(
  { x, y }: { x: number; y: number },
  { width, height }: { width: number; height: number },
) {
  return {
    left: INSET_PX + ((x + 1) / 2) * (width - 2 * INSET_PX),
    // Up is positive in the data, down on a screen.
    top: INSET_PX + ((1 - y) / 2) * (height - 2 * INSET_PX),
  };
}

/** A dot is small; a pointer this close to one means it. */
const REACH_PX = 14;

/** The point under a pointer: a canvas has no elements to ask. */
export function nearest(
  points: readonly UserPoint[],
  size: { width: number; height: number },
  at: { left: number; top: number },
): UserPoint | null {
  let best: UserPoint | null = null;
  let reach = REACH_PX;
  for (const point of points) {
    const { left, top } = place(point, size);
    const distance = Math.hypot(left - at.left, top - at.top);
    if (distance < reach) {
      best = point;
      reach = distance;
    }
  }
  return best;
}
