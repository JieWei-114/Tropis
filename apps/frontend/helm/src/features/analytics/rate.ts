/** Seconds the chart shows. */
export const RATE_SECONDS = 120;

/**
 * Events per second over the last RATE_SECONDS, in a fixed ring of counters:
 * a second is a slot, used again two minutes later. Adding an event costs the
 * same at one per second and at ten thousand, and nothing grows.
 *
 * A digest is drawn at the second it counts, not at the one it came in: two
 * that arrive a moment apart around a full second would else make a peak and a
 * gap. The server's clock is not ours, so its seconds are moved by the smallest
 * difference seen.
 */
export function createRate() {
  const second = new Float64Array(RATE_SECONDS);
  const all = new Float64Array(RATE_SECONDS);
  const errors = new Float64Array(RATE_SECONDS);
  let shift = Infinity;
  return {
    /** `startMs`: the second counted, by the server's clock; `nowMs`: ours. */
    add(startMs: number, nowMs: number, events: number, failed: number) {
      const start = Math.floor(startMs / 1000);
      // The second it came in, which read() shows once it is over: the one
      // before would show as a drop until its digest is here.
      shift = Math.min(shift, Math.floor(nowMs / 1000) - start);
      const at = start + shift;
      const slot = at % RATE_SECONDS;
      if (second[slot] !== at) {
        second[slot] = at;
        all[slot] = 0;
        errors[slot] = 0;
      }
      all[slot] += events;
      errors[slot] += failed;
    },
    /**
     * Seconds ago (negative, oldest first) and the counts of each. The second
     * under way is left out: it would always look like a drop.
     */
    read(nowMs: number): [number[], number[], number[]] {
      const now = Math.floor(nowMs / 1000);
      const out: [number[], number[], number[]] = [[], [], []];
      for (let ago = RATE_SECONDS - 1; ago >= 1; ago -= 1) {
        const slot = (now - ago) % RATE_SECONDS;
        const current = second[slot] === now - ago;
        out[0].push(-ago);
        out[1].push(current ? all[slot] : 0);
        out[2].push(current ? errors[slot] : 0);
      }
      return out;
    },
  };
}
