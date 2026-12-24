import { describe, expect, it } from 'vitest';
import type { UserPoint } from '../../../lib/api';
import { nearest, place } from '../nearest';

const SIZE = { width: 800, height: 400 };
const at = (userId: string, x: number, y: number): UserPoint => ({
  userId,
  name: userId,
  status: 'active',
  x,
  y,
});

describe('nearest', () => {
  const points = [at('left', -1, 0), at('top', 0, 1), at('mid', 0, 0)];

  it('finds the dot under the pointer, where it is drawn', () => {
    for (const point of points) {
      expect(nearest(points, SIZE, place(point, SIZE))).toBe(point);
    }
    expect(place(points[1], SIZE).top).toBeLessThan(place(points[2], SIZE).top);
  });

  it('finds nothing in an empty part', () => {
    expect(nearest(points, SIZE, { left: 600, top: 300 })).toBeNull();
  });
});
