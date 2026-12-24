/**
 * One subscriber's error must not keep the event from the others, nor end the
 * connection that brought it.
 */
export function isolated(run: () => void): void {
  try {
    run();
  } catch (err) {
    console.error('[realtime] a subscriber failed', err);
  }
}
