import { clientFetch, type ClientIdentity } from '../client-version';
import { create, fromJsonString } from '@bufbuild/protobuf';
import { HEADERS } from '@tropis/shared';
import type { Session } from '../auth/session';
import {
  RealtimeEventSchema,
  type RealtimeEvent,
} from '../gen/realtime/v1/realtime_pb';
import { resolveTraceparent, type TraceparentProvider } from '../trace/index';
import { isolated } from './isolated';
import { keepOpen, type Ended } from './keep-open';
import { onePerBrowser } from './one-per-browser';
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

/** What the tab that has the stream tells the others. */
type Told =
  | { open: boolean; position: string }
  | { resync: true }
  /** One frame, as the server sent it. */
  | { id: string | undefined; data: string | undefined };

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
 * One stream however many subscribe, and however many tabs are open
 * (one-per-browser.ts). The tab that takes over asks for what came after the
 * last thing it heard, so nothing is lost then either.
 */
export function createEventStream(options: EventStreamOptions): EventStream {
  const { session, traceparent } = options;
  const send = clientFetch(options.client);
  const url = `${options.baseUrl.replace(/\/$/, '')}/api/realtime/events`;
  const listeners = new Set<(event: RealtimeEvent) => void>();
  const statusListeners = new Set<(open: boolean) => void>();
  let isOpen = false;
  /** The last thing heard, here or by the tab that has the stream. */
  let position = '';
  /** Whether a connection was tried before: it broke, or never opened. */
  let tried = false;
  let close: (() => void) | undefined;

  const setOpen = (open: boolean) => {
    if (open === isOpen) return;
    isOpen = open;
    for (const listener of statusListeners) isolated(() => listener(open));
  };
  const emit = (event: RealtimeEvent) => {
    for (const listener of listeners) isolated(() => listener(event));
  };
  const resync = () =>
    emit(
      create(RealtimeEventSchema, { payload: { case: 'resync', value: {} } }),
    );
  const take = (id: string | undefined, data: string | undefined) => {
    if (id !== undefined) position = id;
    const event = data === undefined ? undefined : decode(data);
    if (event) emit(event);
  };

  const lead = (tell: (told: Told) => void) => {
    let stopped = false;
    // A connection ends some time after it was told to. What it says then is
    // no longer about this stream, which may be open again.
    const report = (open: boolean) => {
      if (stopped) return;
      setOpen(open);
      tell({ open, position });
    };

    const read = async (token: string, signal: AbortSignal): Promise<Ended> => {
      const again = tried;
      tried = true;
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
        // An earlier one failed or broke before it had a position: what
        // happened since cannot be asked for.
        if (again && !position) {
          resync();
          tell({ resync: true });
        }
        const parse = createSseParser((id, data) => {
          if (stopped) return;
          take(id, data);
          tell({ id, data });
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
    return () => {
      stopped = true;
      stop();
    };
  };

  const start = () =>
    onePerBrowser<Told>(url, session, {
      lead,
      state: () => ({ open: isOpen, position }),
      hear(told) {
        if ('open' in told) {
          // This tab slept through something, or came between two frames.
          const missed = position && told.position !== position;
          position = told.position;
          tried = true;
          setOpen(told.open);
          if (missed) resync();
        } else if ('resync' in told) resync();
        else take(told.id, told.data);
      },
      // The position is the previous user's: the next one starts at now.
      forget() {
        position = '';
        tried = false;
        setOpen(false);
      },
    });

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
