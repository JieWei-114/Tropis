/**
 * Turns the text of an event stream, in whatever pieces it arrives, into
 * frames (HTML standard, "Server-sent events"): `field: value` lines, a frame
 * ends at an empty line. Only `id` and `data` mean something here; the rest,
 * comments included, is skipped as the standard says.
 */
export function createSseParser(
  onFrame: (id: string | undefined, data: string | undefined) => void,
): (text: string) => void {
  let rest = '';
  let id: string | undefined;
  let data: string[] = [];

  const line = (text: string) => {
    if (text === '') {
      onFrame(id, data.length ? data.join('\n') : undefined);
      id = undefined;
      data = [];
      return;
    }
    const colon = text.indexOf(':');
    const field = colon < 0 ? text : text.slice(0, colon);
    const value = colon < 0 ? '' : text.slice(colon + 1).replace(/^ /, '');
    if (field === 'data') data.push(value);
    else if (field === 'id') id = value;
  };

  return (text) => {
    // A \r at the very end may be half of a \r\n: it waits for the next piece.
    const lines = (rest + text).split(/\r\n|\n|\r(?!$)/);
    rest = lines.pop()!;
    lines.forEach(line);
  };
}
