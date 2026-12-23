/**
 * Tracking — client-side user-behavior tracker.
 *
 * Design:
 *   - Events are buffered and flushed as a batch to `POST <endpoint>` (the
 *     backend's REST ingest, /api/v1/track). REST because an RPC call cannot be
 *     used with navigator.sendBeacon.
 *   - Flush triggers: buffer reaches maxBatch, the flush interval fires, or
 *     the page is being hidden/unloaded (visibilitychange:hidden + pagehide),
 *     where delivery uses navigator.sendBeacon with a fetch(keepalive) fallback.
 *   - Fire-and-forget: tracking must NEVER throw or break the host app.
 *   - SSR/Node safe: when `window` is undefined every method is a no-op.
 *   - Consent first (consent.ts): until the person may be tracked, no id is
 *     made, nothing is stored and nothing is sent; an event of that time is
 *     dropped, not kept for later. Withdrawing deletes what was stored.
 *   - Trace context: the fetch delivery carries a `traceparent`; a beacon
 *     cannot set headers, so a beacon batch starts its trace on the server.
 */

import { HEADERS, TRACKING_EVENTS } from '@tropis/shared';
import { resolveTraceparent, type TraceparentProvider } from '../trace/index';
import type { TrackingConsent } from './consent';

export {
  createTrackingConsent,
  type ConsentChoice,
  type ConsentState,
  type TrackingConsent,
} from './consent';

export interface TrackerOptions {
  /** Full ingest URL, e.g. http://localhost:3100/api/v1/track */
  endpoint: string;
  /** Asked before anything is stored or sent. Required: no tracker without it. */
  consent: Pick<TrackingConsent, 'get' | 'subscribe'>;
  /** Optional bearer token supplier (ingest is public; token is optional). */
  getToken?: () => string | null;
  /**
   * Tenant the events belong to. Sent as `?tenant=` because
   * navigator.sendBeacon cannot set headers; without it (and without a
   * token) the backend rejects the batch.
   */
  tenantId?: string;
  /** Active W3C traceparent per batch; a fresh trace when it returns none. */
  traceparent?: TraceparentProvider;
  /** Interval between automatic flushes (default 5000 ms). */
  flushIntervalMs?: number;
  /** Flush as soon as the buffer reaches this size (default 10). */
  maxBatch?: number;
}

export interface TrackedEvent {
  eventId: string;
  eventName: string;
  anonymousId: string;
  userId?: string;
  sessionId: string;
  page: string;
  referrer: string;
  userAgent: string;
  screen: string;
  props: Record<string, unknown>;
  timestamp: number; // epoch ms
}

export interface Tracker {
  /** Record a named event with optional properties. Never throws. */
  track(event: string, props?: Record<string, unknown>): void;
  /** Record a page view. */
  page(path: string): void;
  /** Attach a userId — subsequent events carry both anonymousId and userId. */
  identify(userId: string): void;
  /**
   * Sign-out: sends what the previous user produced, then drops the userId
   * and the anonymousId, so the next person on this browser is not tied to
   * the previous one.
   */
  reset(): void;
  /**
   * Record an A/B experiment exposure — emits the registered
   * 'experiment.exposed' tracking event with { experiment, variant }
   * (see docs/tracking-plan.md → Experiments).
   */
  exposeExperiment(experiment: string, variant: string): void;
  /** Force-send the current buffer. */
  flush(): void;
  /** Flush and remove all listeners/timers. */
  destroy(): void;
}

const ANON_ID_KEY = 'trk_anon_id';
const SESSION_KEY = 'trk_session';
const SESSION_TTL_MS = 30 * 60 * 1000; // 30-min sliding window
/** Base pause before the one retry of a failed batch. */
const RETRY_DELAY_MS = 2000;

// ── Helpers (all defensive: storage may be unavailable) ──────────────────────

function uuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // A page served over plain HTTP has no randomUUID, but getRandomValues
  // works there: the same v4 id from the same source, so ids never collide
  // the way Math.random ones can.
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (n) => n.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

function getAnonymousId(): string {
  try {
    const existing = window.localStorage.getItem(ANON_ID_KEY);
    if (existing) return existing;
  } catch {
    /* storage blocked: a per-page id still works */
  }
  const id = uuid();
  try {
    window.localStorage.setItem(ANON_ID_KEY, id);
  } catch {
    /* storage blocked: the id lives for this page only */
  }
  return id;
}

/** Removes every id this tracker keeps on the device. */
function forgetIds(): void {
  try {
    window.localStorage.removeItem(ANON_ID_KEY);
    window.sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* storage blocked: nothing was stored */
  }
}

/** Session id in sessionStorage with a 30-minute sliding expiry. */
function getSessionId(): string {
  const now = Date.now();
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (raw) {
      const { id, ts } = JSON.parse(raw) as { id: string; ts: number };
      if (id && now - ts < SESSION_TTL_MS) {
        window.sessionStorage.setItem(
          SESSION_KEY,
          JSON.stringify({ id, ts: now }),
        );
        return id;
      }
    }
    const id = uuid();
    window.sessionStorage.setItem(SESSION_KEY, JSON.stringify({ id, ts: now }));
    return id;
  } catch {
    return 'no-session';
  }
}

const NOOP_TRACKER: Tracker = {
  track: () => undefined,
  page: () => undefined,
  identify: () => undefined,
  reset: () => undefined,
  exposeExperiment: () => undefined,
  flush: () => undefined,
  destroy: () => undefined,
};

// ── Factory ───────────────────────────────────────────────────────────────────

export function createTracker(options: TrackerOptions): Tracker {
  // SSR / Node safety — no window, no tracking.
  if (typeof window === 'undefined') return NOOP_TRACKER;

  const {
    consent,
    getToken,
    tenantId,
    traceparent,
    flushIntervalMs = 5000,
    maxBatch = 10,
  } = options;
  const endpoint = tenantId
    ? `${options.endpoint}${options.endpoint.includes('?') ? '&' : '?'}tenant=${encodeURIComponent(tenantId)}`
    : options.endpoint;

  /** Made with the first event, never before consent. */
  let anonymousId: string | undefined;
  let userId: string | undefined;
  let buffer: TrackedEvent[] = [];
  let destroyed = false;

  const context = () => ({
    page: window.location?.pathname ?? '',
    referrer: typeof document !== 'undefined' ? document.referrer : '',
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
    screen: window.screen
      ? `${window.screen.width}x${window.screen.height}`
      : '',
  });

  /**
   * Send a batch. `beacon: true` on page hide (sendBeacon survives unload).
   *
   * A batch that got no answer, a 429 or a 5xx is sent once more after a
   * short, jittered pause. Sending it twice is safe: every event carries its
   * eventId, the consumer skips one it already wrote and the OLAP table
   * collapses rows with the same event_id. A 4xx other than 429 is the batch
   * itself being refused, so it is not retried.
   */
  const send = (
    events: TrackedEvent[],
    beacon: boolean,
    retried = false,
  ): void => {
    if (events.length === 0) return;
    const retryOnce = () => {
      if (retried || destroyed) return;
      setTimeout(
        () => {
          if (consent.get().allowed) send(events, false, true);
        },
        RETRY_DELAY_MS + Math.random() * RETRY_DELAY_MS,
      );
    };
    const body = JSON.stringify({ events });
    try {
      if (beacon && typeof navigator !== 'undefined' && navigator.sendBeacon) {
        const ok = navigator.sendBeacon(
          endpoint,
          new Blob([body], { type: 'application/json' }),
        );
        if (ok) return;
        // fall through to fetch if the beacon was rejected (e.g. quota)
      }
      const token = getToken?.();
      void fetch(endpoint, {
        method: 'POST',
        keepalive: true,
        headers: {
          'Content-Type': 'application/json',
          [HEADERS.TRACEPARENT]: resolveTraceparent(traceparent),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body,
      })
        .then((res) => {
          if (res.status === 429 || res.status >= 500) retryOnce();
        })
        .catch(retryOnce);
    } catch {
      /* fire-and-forget — never throw */
    }
  };

  const flushBuffer = (beacon = false): void => {
    const events = buffer;
    buffer = [];
    send(events, beacon);
  };

  const enqueue = (eventName: string, props: Record<string, unknown>): void => {
    if (destroyed || !consent.get().allowed) return;
    try {
      anonymousId ??= getAnonymousId();
      buffer.push({
        eventId: uuid(),
        eventName,
        anonymousId,
        userId,
        sessionId: getSessionId(),
        props,
        timestamp: Date.now(),
        ...context(),
      });
      if (buffer.length >= maxBatch) flushBuffer();
    } catch {
      /* never throw */
    }
  };

  // Withdrawn, or never given: an id an earlier version stored goes as well.
  const onConsent = () => {
    if (consent.get().allowed) return;
    buffer = [];
    anonymousId = undefined;
    forgetIds();
  };
  onConsent();
  const offConsent = consent.subscribe(onConsent);

  // ── Flush triggers ──────────────────────────────────────────────────────
  const timer = window.setInterval(() => flushBuffer(), flushIntervalMs);

  const onVisibility = () => {
    if (document.visibilityState === 'hidden') flushBuffer(true);
  };
  const onPageHide = () => flushBuffer(true);

  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onPageHide);

  return {
    track(event, props = {}) {
      enqueue(event, props);
    },
    page(path) {
      enqueue(TRACKING_EVENTS.PAGE_VIEW.name, { path });
    },
    identify(id) {
      userId = id;
    },
    reset() {
      flushBuffer();
      userId = undefined;
      anonymousId = undefined;
      forgetIds();
    },
    exposeExperiment(experiment, variant) {
      enqueue(TRACKING_EVENTS.EXPERIMENT_EXPOSED.name, { experiment, variant });
    },
    flush() {
      flushBuffer();
    },
    destroy() {
      flushBuffer(true);
      destroyed = true;
      offConsent();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
    },
  };
}
