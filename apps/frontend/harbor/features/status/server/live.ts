import 'server-only';
import { SAMPLES, type Sample } from '../sample';
import { checkApi } from './checks';

const EVERY_MS = 5_000;
/** Each viewer holds a connection open, so there is an end to them. */
const MAX_VIEWERS = 500;

type Send = (sample: Sample) => void;

/**
 * One measurement for everybody: however many people watch, the backend is
 * asked once every five seconds, and not at all when nobody does. A plain
 * page that polled would multiply the load by its visitors.
 */
class LiveSamples {
  private readonly viewers = new Map<Send, () => void>();
  private samples: Sample[] = [];
  // Continues over a restart, so a browser that comes back is not told that
  // it has seen everything.
  private nextId = Date.now();
  private timer: NodeJS.Timeout | null = null;

  /** False when there is no room. `end` is called when the server stops. */
  join(send: Send, end: () => void, lastSeen: number): boolean {
    if (this.viewers.size >= MAX_VIEWERS) return false;
    for (const sample of this.samples) if (sample.id > lastSeen) send(sample);
    this.viewers.set(send, end);
    if (!this.timer) {
      this.timer = setInterval(() => void this.measure(), EVERY_MS);
      void this.measure();
    }
    return true;
  }

  leave(send: Send): void {
    this.viewers.delete(send);
    if (this.viewers.size > 0 || !this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
    this.samples = [];
  }

  /** Open streams would keep the server from stopping. */
  close(): void {
    for (const [send, end] of [...this.viewers]) {
      end();
      this.leave(send);
    }
  }

  private async measure(): Promise<void> {
    const { ms } = await checkApi();
    const sample = { id: this.nextId++, ms };
    this.samples = [...this.samples, sample].slice(-SAMPLES);
    for (const send of this.viewers.keys()) send(sample);
  }
}

const live = new LiveSamples();
process.once('SIGTERM', () => live.close());

/**
 * The measurements as server-sent events: an answer that does not end, one
 * `data:` line for each. The browser reconnects by itself and says in
 * `Last-Event-ID` what it saw last, so it gets what it missed and no more.
 */
export function liveResponse(request: Request): Response {
  const lastSeen = Number(request.headers.get('last-event-id')) || 0;
  const encoder = new TextEncoder();
  let leave = () => {};
  let joined = false;

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const send: Send = (sample) => {
        // A viewer that reads too slowly would pile up memory here.
        if ((controller.desiredSize ?? 0) < -SAMPLES) return end();
        controller.enqueue(
          encoder.encode(
            `id: ${sample.id}\ndata: ${JSON.stringify(sample)}\n\n`,
          ),
        );
      };
      const end = () => {
        leave();
        controller.close();
      };
      leave = () => {
        leave = () => {};
        live.leave(send);
      };
      // How long the browser waits before it comes back.
      controller.enqueue(encoder.encode('retry: 3000\n\n'));
      joined = live.join(send, end, lastSeen);
      if (joined) {
        request.signal.addEventListener('abort', () => leave(), { once: true });
      }
    },
    cancel: () => leave(),
  });

  if (!joined) {
    return new Response(null, {
      status: 503,
      headers: { 'retry-after': '60' },
    });
  }
  return new Response(body, {
    headers: {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store, no-transform',
      // For an nginx in between, which would hold the lines back.
      'x-accel-buffering': 'no',
    },
  });
}
