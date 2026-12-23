/**
 * Realtime — thin wrapper over the Socket.io gateway at /ws with
 * auto-reconnect and race protection (a second connect while a socket is
 * connected or mid-handshake reuses the existing one).
 *
 * Reconnecting never gives up. Socket.io retries a dropped connection on its
 * own, with exponential backoff capped at 30 s and jitter (so a restarted
 * server is not hit by every client in the same second), but it stops in two
 * cases: the server closed the socket itself (`io server disconnect`, e.g. a
 * token that expired) and a handshake the server refused. Both are retried
 * here on the same backoff, reading the token again each time. Coming back
 * online or back to the tab retries at once instead of waiting out the delay.
 */

import {
  REALTIME_EVENTS,
  isRealtimePayload,
  type RealtimeEventName,
  type RealtimePayloads,
} from '@tropis/shared';
import { io, Socket } from 'socket.io-client';

let socket: Socket | null = null;

/**
 * Every active subscriber. The socket is a singleton shared by all callers, so
 * the set is what makes each caller's handler reachable when it joins an
 * already-open socket, and what tells a cleanup whether anyone is still
 * listening before it disconnects.
 */
const listeners = new Set<(e: WsEvent) => void>();
const statusListeners = new Set<(connected: boolean) => void>();

const RETRY_BASE_MS = 1000;
const RETRY_MAX_MS = 30_000;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryAttempt = 0;

function emitStatus(connected: boolean): void {
  for (const listener of statusListeners) {
    try {
      listener(connected);
    } catch {
      /* same isolation as fanOut */
    }
  }
}

function fanOut(e: WsEvent): void {
  for (const listener of listeners) {
    try {
      listener(e);
    } catch {
      /* one subscriber's error must not keep the event from the others */
    }
  }
}

/** A push's name: the shared realtime contract (`REALTIME_EVENTS`). */
export type WsEventName = RealtimeEventName;

/** A push, its data typed by its name. */
export type WsEvent = {
  [N in RealtimeEventName]: { name: N; data: RealtimePayloads[N] };
}[RealtimeEventName];

const WATCHED = Object.values(REALTIME_EVENTS);

export interface RealtimeOptions {
  /** Socket.io gateway origin, e.g. http://localhost:3100 (namespace /ws is appended). */
  url: string;
  /**
   * Bearer token for the handshake; connection is skipped when null. A
   * function is read again on every reconnect, so a reconnect after a token
   * refresh presents the new token.
   */
  token: string | null | (() => string | null);
  /**
   * Called with the connection state now and on every change, so a "live"
   * badge follows the socket instead of a one-off read.
   */
  onStatus?: (connected: boolean) => void;
  /**
   * Gets a new access token (the app's single-flight session refresh). Called
   * before a reconnect when there is no valid token: the server drops a
   * socket whose token expired, and an idle tab has nobody else refreshing.
   */
  refresh?: () => Promise<unknown>;
}

interface Session {
  token: () => string | null;
  refresh?: () => Promise<unknown>;
}

/** Full-jitter backoff: a random delay up to min(30 s, 1 s × 2^attempt). */
function retryDelay(attempt: number): number {
  const cap = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempt);
  return Math.max(RETRY_BASE_MS, Math.random() * cap);
}

function clearRetry(): void {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
}

async function reconnectNow(session: Session): Promise<void> {
  clearRetry();
  if (!socket || socket.connected) return;
  if (!session.token() && session.refresh) {
    try {
      await session.refresh();
    } catch {
      /* no session to restore: stay disconnected until the next sign-in */
    }
  }
  // The token is read again: signed out meanwhile means nothing to present.
  if (socket && !socket.connected && session.token()) socket.connect();
}

function scheduleReconnect(session: Session): void {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void reconnectNow(session);
  }, retryDelay(retryAttempt++));
}

let detachWake: (() => void) | null = null;

/** Retries at once when the network or the tab comes back. */
function attachWake(session: Session): void {
  if (typeof window === 'undefined' || detachWake) return;
  const wake = () => void reconnectNow(session);
  const onVisible = () => {
    if (document.visibilityState === 'visible') wake();
  };
  window.addEventListener('online', wake);
  document.addEventListener('visibilitychange', onVisible);
  detachWake = () => {
    window.removeEventListener('online', wake);
    document.removeEventListener('visibilitychange', onVisible);
    detachWake = null;
  };
}

/**
 * Connect to the Socket.io gateway at /ws.
 * Returns a cleanup function — call it on unmount or logout.
 */
export function connectRealtime(
  options: RealtimeOptions,
  onEvent: (e: WsEvent) => void,
): () => void {
  const { url, token, onStatus, refresh } = options;
  const currentToken = typeof token === 'function' ? token : () => token;
  const session: Session = { token: currentToken, refresh };
  if (!currentToken()) return () => {};

  listeners.add(onEvent);
  if (onStatus) {
    statusListeners.add(onStatus);
    onStatus(socket?.connected ?? false);
  }

  // One socket for the whole app; a second connect only registers a listener.
  if (!socket || !(socket.connected || socket.active)) {
    // A socket that exhausted its reconnection attempts is inactive but still
    // holds its handlers — detach it explicitly instead of orphaning it.
    if (socket) {
      socket.removeAllListeners();
      socket.disconnect();
    }
    socket = io(`${url}/ws`, {
      auth: (cb: (data: { token: string | null }) => void) =>
        cb({ token: currentToken() }),
      transports: ['websocket'],
      // No attempt limit: a dead socket would stay dead until the next login.
      reconnectionDelay: RETRY_BASE_MS,
      reconnectionDelayMax: RETRY_MAX_MS,
      randomizationFactor: 0.5,
    });

    socket.on('connect', () => {
      retryAttempt = 0;
      clearRetry();
      emitStatus(true);
      // Round-trip probe; the gateway answers with 'pong' from its
      // @SubscribeMessage('ping') handler, confirming the namespace is live.
      socket?.emit('ping');
    });

    socket.on('disconnect', (reason: string) => {
      emitStatus(false);
      // The one reason Socket.io does not retry by itself.
      if (reason === 'io server disconnect') scheduleReconnect(session);
    });

    socket.on('connect_error', () => {
      // An inactive socket after an error is one the server refused (say, an
      // expired token); Socket.io will not retry it.
      if (socket && !socket.active) scheduleReconnect(session);
    });

    attachWake(session);

    // Checked against the contract at the edge: a payload of the wrong shape
    // (a backend and a client a version apart) is dropped here instead of
    // breaking whatever reads it.
    for (const ev of WATCHED) {
      socket.on(ev, (data: unknown) => {
        if (isRealtimePayload(ev, data)) {
          fanOut({ name: ev, data } as WsEvent);
        } else {
          console.warn(
            `[realtime] dropped a ${ev} push that does not match its contract`,
          );
        }
      });
    }
  }

  return () => {
    listeners.delete(onEvent);
    if (onStatus) statusListeners.delete(onStatus);
    // Close only once nobody is listening any more.
    if (listeners.size === 0 && socket) {
      clearRetry();
      retryAttempt = 0;
      detachWake?.();
      socket.removeAllListeners();
      socket.disconnect();
      socket = null;
    }
  };
}

export function isRealtimeConnected(): boolean {
  return socket?.connected ?? false;
}
