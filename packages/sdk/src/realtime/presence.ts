import { create, fromJson, toJson, type JsonValue } from '@bufbuild/protobuf';
import { io } from 'socket.io-client';
import type { Session } from '../auth/session';
import {
  PresenceState,
  PresenceUpdateSchema,
  SetPresenceSchema,
  type PresenceUpdate,
} from '../gen/realtime/v1/realtime_pb';
import { isolated } from './isolated';
import { keepOpen, type Ended } from './keep-open';
import { onePerBrowser } from './one-per-browser';

export interface PresenceOptions {
  /** Origin of the Socket.IO server, e.g. http://localhost:3100. */
  url: string;
  /** `api.session` of the client this belongs to. */
  session: Session;
}

/** Who is online, by user id: active, or away (connected, every tab hidden). */
export type OnlineUsers = ReadonlyMap<string, 'active' | 'away'>;

export interface Presence {
  /**
   * Counts the user as online for as long as someone is subscribed: active
   * while a tab of theirs is visible, away while all are hidden. `onChange`
   * hears who else is online in the tenant, if the user may see that; null
   * while it is not known (not connected, or not allowed).
   */
  subscribe(onChange?: (online: OnlineUsers | null) => void): () => void;
}

/**
 * Presence over Socket.IO (namespace /ws), the one thing that goes both ways.
 * What the server has to say otherwise comes over the event stream. One socket
 * for all tabs of the browser (one-per-browser.ts).
 *
 * Socket.IO's own reconnect is off: it stops for good when the server closed
 * the socket or refused the handshake, which is what an expired token looks
 * like. keepOpen covers those and every other end alike.
 */
export function createPresence({ url, session }: PresenceOptions): Presence {
  const listeners = new Set<(online: OnlineUsers | null) => void>();
  let online: Map<string, 'active' | 'away'> | null = null;
  let visible = true;
  /** Tells the server whether somebody looks, while there is a connection. */
  let tellState: (() => void) | undefined;
  let close: (() => void) | undefined;

  const publish = (next: typeof online) => {
    if (next === online) return;
    online = next;
    for (const listener of listeners) isolated(() => listener(next));
  };

  const connect = (
    token: string,
    signal: AbortSignal,
    changed: (next: typeof online) => void,
  ): Promise<Ended> =>
    new Promise((resolve) => {
      const socket = io(`${url.replace(/\/$/, '')}/ws`, {
        auth: { token },
        // Long polling first would need every request on the same pod.
        transports: ['websocket'],
        reconnection: false,
        forceNew: true,
      });
      const tell = () => {
        const state = visible ? PresenceState.ACTIVE : PresenceState.AWAY;
        socket.emit(
          'presence.set',
          toJson(SetPresenceSchema, create(SetPresenceSchema, { state })),
        );
      };
      const end = () => {
        signal.removeEventListener('abort', end);
        if (tellState === tell) tellState = undefined;
        socket.removeAllListeners();
        socket.disconnect();
        changed(null);
        resolve({});
      };
      signal.addEventListener('abort', end, { once: true });
      tellState = tell;
      socket.on('connect', tell);
      socket.on('disconnect', end);
      socket.on('connect_error', end);
      socket.on('presence', (body: JsonValue) => {
        const update = decode(body);
        if (update) changed(applied(online, update));
      });
    });

  const start = () =>
    onePerBrowser<{ online: [string, 'active' | 'away'][] | null }>(
      `${url}/ws`,
      session,
      {
        lead(tell) {
          let stopped = false;
          const changed = (next: typeof online) => {
            if (stopped) return;
            publish(next);
            tell({ online: next && [...next] });
          };
          const stop = keepOpen(session, (token, signal) =>
            connect(token, signal, changed),
          );
          return () => {
            stopped = true;
            stop();
          };
        },
        state: () => ({ online: online && [...online] }),
        hear: (told) => publish(told.online && new Map(told.online)),
        forget: () => publish(null),
        look(now) {
          if (now === visible) return;
          visible = now;
          tellState?.();
        },
      },
    );

  return {
    subscribe(onChange) {
      const listener = (users: OnlineUsers | null) => onChange?.(users);
      listeners.add(listener);
      isolated(() => listener(online));
      close ??= start();
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        close?.();
        close = undefined;
      };
    },
  };
}

function decode(body: JsonValue): PresenceUpdate | undefined {
  try {
    return fromJson(PresenceUpdateSchema, body, { ignoreUnknownFields: true });
  } catch {
    console.warn('[realtime] dropped a presence update: not the contract');
    return undefined;
  }
}

/** A new map with the update in it, so a comparison by reference sees it. */
function applied(
  online: OnlineUsers | null,
  { snapshot, users }: PresenceUpdate,
): Map<string, 'active' | 'away'> {
  const next = new Map(snapshot ? [] : online);
  for (const { userId, state } of users) {
    if (state === PresenceState.ACTIVE) next.set(userId, 'active');
    else if (state === PresenceState.AWAY) next.set(userId, 'away');
    else next.delete(userId);
  }
  return next;
}
