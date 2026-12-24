import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEventStream } from '../event-stream';
import { sessionDouble } from './session-double';

describe('event stream, closed and opened again at once', () => {
  afterEach(() => vi.unstubAllGlobals());

  // Reproduces the gap: the first connection, still ending, reported "closed"
  // after the second had opened, so the badge said "connecting" for good.
  it('is open while the second connection is, whatever the first still does', async () => {
    // Arrange: the first answer comes although it was aborted, as it does
    // when it was already on its way.
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) =>
      Promise.resolve(
        new Response(
          new ReadableStream({
            start(controller) {
              init.signal?.addEventListener('abort', () =>
                setTimeout(() => controller.error(new Error('aborted')), 20),
              );
            },
          }),
        ),
      ),
    );
    const { session } = sessionDouble();
    const events = createEventStream({ baseUrl: 'http://api.test', session });
    const first = vi.fn();
    const second = vi.fn();

    // Act
    const stop = events.subscribe(vi.fn(), first);
    await vi.waitFor(() => expect(first).toHaveBeenLastCalledWith(true));
    stop();
    const stopSecond = events.subscribe(vi.fn(), second);
    await vi.waitFor(() => expect(second).toHaveBeenLastCalledWith(true));
    await new Promise((resolve) => setTimeout(resolve, 60));

    // Assert
    expect(second).toHaveBeenLastCalledWith(true);
    stopSecond();
  });
});
