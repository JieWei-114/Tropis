import { projectTo2d } from '../services/projection';

describe('projectTo2d', () => {
  it('keeps groups apart and a group together', () => {
    const near = (axis: number, wobble: number) =>
      Array.from({ length: 16 }, (_, i) =>
        i === axis ? 1 : i === 15 ? wobble : 0,
      );
    const points = projectTo2d([
      near(0, 0.01),
      near(0, 0.02),
      near(5, 0.01),
      near(5, 0.02),
    ]);

    const apart = (a: number, b: number) =>
      Math.hypot(points[a].x - points[b].x, points[a].y - points[b].y);
    expect(apart(0, 2)).toBeGreaterThan(1);
    expect(Math.abs(points[0].x - points[1].x)).toBeLessThan(0.1);
  });

  it('answers for nobody, for one, and for people who are all the same', () => {
    expect(projectTo2d([])).toEqual([]);
    expect(projectTo2d([[1, 2, 3]])).toEqual([{ x: 0, y: 0 }]);
    const same = projectTo2d([
      [0, 0, 0],
      [0, 0, 0],
    ]);
    expect(same).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 0 },
    ]);
  });
});
