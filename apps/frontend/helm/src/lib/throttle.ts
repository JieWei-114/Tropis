/**
 * Runs `fn` at once, then at most every `ms`, and once more at the end when
 * calls came in between: without that last run, what the final calls of a
 * burst announced would stay unread until the next burst.
 */
export function throttle(
  fn: () => void,
  ms: number,
): { (): void; cancel(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let again = false;
  const run = () => {
    fn();
    timer = setTimeout(() => {
      timer = undefined;
      if (again) {
        again = false;
        run();
      }
    }, ms);
  };
  const throttled = () => {
    if (timer === undefined) run();
    else again = true;
  };
  throttled.cancel = () => {
    clearTimeout(timer);
    timer = undefined;
    again = false;
  };
  return throttled;
}
