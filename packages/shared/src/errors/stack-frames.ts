/** `at f (https://host/x.js?v=1:1:2)` and `f@https://host/x.js:1:2`. */
const isFrame = (line: string): boolean =>
  /^\s*at ./.test(line) || (line.includes('@') && /:\d+:\d+$/.test(line));

/**
 * The frames of a stack, which is what a browser may report of an error. Its
 * first line repeats the message, and URLs may carry a query: both can hold
 * user data, so neither is kept.
 */
export function stackFrames(stack: string | undefined): string {
  return (stack ?? '')
    .split('\n')
    .filter(isFrame)
    .slice(0, 50)
    .map((line) => line.trim().replace(/[?#][^:)\s]*/g, ''))
    .join('\n');
}
