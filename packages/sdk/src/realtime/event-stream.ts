import { clientFetch, type ClientIdentity } from '../client-version';
import { create, fromJsonString } from '@bufbuild/protobuf';
import { HEADERS } from '@tropis/shared';
import type { Session } from '../auth/session';
import {
  RealtimeEventSchema,
  type RealtimeEvent,
} from '../gen/realtime/v1/realtime_pb';
import { resolveTraceparent, type TraceparentProvider } from '../trace/index';
import { keepOpen, type Ended } from './keep-open';
import { createSseParser } from './sse-parser';

/**
 * The server sends something every 20 s. After this long without a byte the
 * connection is dead, though no error said so (a laptop that slept, a proxy
 * that forgot it), and it is opened again.
 */
const SILENCE_MS = 45_000;

export interface EventStreamOptions {
  /** REST API origin, e.g. http://localhost:3100 (the SDK appends /api). */
  baseUrl: string;
  /** `api.session` of the client this belongs to. */
  session: Session;
  /** Active W3C traceparent per connection; a fresh trace when it returns none. */
  traceparent?: TraceparentProvider;
  /** Which app is calling. */
  client?: ClientIdentity;
}

export interface EventStream {
  /**
   * Hears every event from now on, and whether the stream is open, now and on
   * each change. The first subscriber opens the stream, the last one to
   * unsubscribe (the returned function) closes it.
   */
  subscribe(
    onEvent: (event: RealtimeEvent) => void,
    onStatus?: (open: boolean) => void,
  ): () => void;
}

/**
 * What the server pushes to the signed-in user, over Server-Sent Events
 * (GET /api/realtime/events).
 *
 * Read with fetch, not the browser's EventSource, which cannot send an
 * Authorization header; a token in the URL would end up in access logs.
 *
 * Nothing is lost over a reconnect: the client says where it was
 * (Last-Event-ID) and is given what it missed. When the server no longer has
 * all of it, a `resync` event says so: refetch what is on screen.
 *
 * One stream however many subscribe. Over HTTP/1.1 (local development) a
 * browser opens six connections per host over all tabs, and each tab's stream
 * is one of them; over HTTP/2, which the gateway speaks, that limit is gone.
 */
export function createEventStream(options: EventStreamOptions): EventStream {
  const { session, traceparent } = options;
  const send = clientFetch(options.client);
  const url = `${options.baseUrl.replace(/\/$/, '')}/api/realtime/events`;
  const listeners = new Set<(event: RealtimeEvent) => void>();
  const statusListeners = new Set<(open: boolean) => void>();
  let isOpen = false;
  let close: (() => void) | undefined;

  const setOpen = (open: boolean) => {
    if (open === isOpen) return;
    isOpen = open;
    for (const listener of statusListeners) isolated(() => listener(open));
  };
  const emit = (event: RealtimeEvent) => {
    for (const listener of listeners) isolated(() => listener(event));
  };

  const start = () => {
    let position = '';
    let openedBefore = false;
    let stopped = false;
    // A connection ends some time after it was told to. What it says then is
    // no longer about this stream, which may be open again.
    const report = (open: boolean) => {
      if (!stopped) setOpen(open);
    };

    const read = async (token: string, signal: AbortSignal): Promise<Ended> => {
      const request = new AbortController();
      const abort = () => request.abort();
      signal.addEventListener('abort', abort, { once: true });
      let silence = setTimeout(abort, SILENCE_MS);
      try {
        const res = await send(url, {
          signal: request.signal,
          cache: 'no-store',
          headers: {
            Accept: 'text/event-stream',
            Authorization: `Bearer ${token}`,
            [HEADERS.TRACEPARENT]: resolveTraceparent(traceparent),
            ...(position && { 'Last-Event-ID': position }),
          },
        });
        if (!res.ok || !res.body) {
          void res.body?.cancel().catch(() => undefined);
          return {
            unauthorized: res.status === 401,
            retryAfterMs: (Number(res.headers.get('Retry-After')) || 0) * 1000,
          };
        }
        report(true);
        // It was open and got no position before it broke: what happened in
        // between cannot be asked for.
        if (openedBefore && !position) {
          emit(
            create(RealtimeEventSchema, {
              payload: { case: 'resync', value: {} },
            }),
          );
        }
        openedBefore = true;
        const parse = createSseParser((id, data) => {
          if (id !== undefined) position = id;
          const event = data === undefined ? undefined : decode(data);
          if (event) emit(event);
        });
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return {};
          clearTimeout(silence);
          silence = setTimeout(abort, SILENCE_MS);
          parse(decoder.decode(value, { stream: true }));
        }
      } finally {
        clearTimeout(silence);
        signal.removeEventListener('abort', abort);
        report(false);
      }
    };

    const stop = keepOpen(session, read);
    // The position is the previous user's: the next one starts at now.
    const offToken = session.onTokenChange((token) => {
      if (token) return;
      position = '';
      openedBefore = false;
    });
    return () => {
      stopped = true;
      offToken();
      stop();
    };
  };

  return {
    subscribe(onEvent, onStatus) {
      // Wrapped, so one function subscribed twice counts twice.
      const event = (e: RealtimeEvent) => onEvent(e);
      const status = onStatus && ((open: boolean) => onStatus(open));
      listeners.add(event);
      if (status) {
        statusListeners.add(status);
        isolated(() => status(isOpen));
      }
      close ??= start();
      return () => {
        listeners.delete(event);
        if (status) statusListeners.delete(status);
        if (listeners.size > 0) return;
        close?.();
        close = undefined;
        isOpen = false;
      };
    },
  };
}

/**
 * The event, or undefined for one this version cannot use: of a kind added
 * later, or not the contract at all.
 */
function decode(data: string): RealtimeEvent | undefined {
  try {
    const event = fromJsonString(RealtimeEventSchema, data, {
      ignoreUnknownFields: true,
    });
    return event.payload.case ? event : undefined;
  } catch {
    console.warn('[realtime] dropped an event that is not the contract');
    return undefined;
  }
}

/** One subscriber's error must not keep the event from the others. */
function isolated(run: () => void): void {
  try {
    run();
  } catch (err) {
    console.error('[realtime] a subscriber failed', err);
  }
}
