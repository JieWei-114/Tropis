/**
 * Principal component analysis, down to two dimensions: turns embeddings
 * into points a chart can place, close together when they are alike.
 *
 * The two directions kept are those along which the vectors differ most.
 * They are found by power iteration: a vector multiplied by the covariance
 * again and again turns towards its strongest direction. The covariance is
 * never built (384 × 384); multiplying by the rows and back is the same.
 *
 * t-SNE and UMAP separate clusters better, but cost far more and place the
 * same person elsewhere on every run; this gives the same answer each time.
 */
const ITERATIONS = 40;

const dot = (a: Float64Array, b: Float64Array): number => {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += a[i] * b[i];
  return sum;
};

function normalise(v: Float64Array): number {
  const length = Math.sqrt(dot(v, v));
  if (length > 0) for (let i = 0; i < v.length; i += 1) v[i] /= length;
  return length;
}

/** One point per vector, in order, each coordinate in [-1, 1]. */
export function projectTo2d(
  vectors: readonly (readonly number[])[],
): { x: number; y: number }[] {
  if (vectors.length === 0) return [];
  const width = vectors[0].length;

  // Similarity is by angle (cosine), so length must not count.
  const rows = vectors.map((v) => {
    const row = Float64Array.from(v);
    normalise(row);
    return row;
  });
  const mean = new Float64Array(width);
  for (const row of rows) {
    for (let i = 0; i < width; i += 1) mean[i] += row[i] / rows.length;
  }
  for (const row of rows) {
    for (let i = 0; i < width; i += 1) row[i] -= mean[i];
  }

  const axis = (): number[] => {
    // A fixed start with a part of every direction, not a random one: the
    // same people give the same picture.
    let v = Float64Array.from({ length: width }, (_, i) => 1 / (i + 1));
    normalise(v);
    for (let n = 0; n < ITERATIONS; n += 1) {
      const next = new Float64Array(width);
      for (const row of rows) {
        const weight = dot(row, v);
        for (let i = 0; i < width; i += 1) next[i] += weight * row[i];
      }
      // Nothing differs in any direction left.
      if (normalise(next) < 1e-12) return rows.map(() => 0);
      v = next;
    }
    const along = rows.map((row) => dot(row, v));
    // Taken out of the rows, so the next axis is another direction.
    rows.forEach((row, r) => {
      for (let i = 0; i < width; i += 1) row[i] -= along[r] * v[i];
    });
    return along;
  };

  const xs = axis();
  const ys = axis();
  // One scale for both: stretching the weaker axis to full width would put
  // people who hardly differ far apart.
  const reach = [...xs, ...ys].reduce(
    (max, a) => Math.max(max, Math.abs(a)),
    0,
  );
  const scale = reach < 1e-9 ? 0 : 1 / reach;
  return xs.map((x, i) => ({ x: x * scale, y: ys[i] * scale }));
}
