/** One measurement, as /api/live sends it. */
export interface Sample {
  id: number;
  /** Null when no answer came. */
  ms: number | null;
}

/** How many the server keeps and the chart shows: five minutes. */
export const SAMPLES = 60;
