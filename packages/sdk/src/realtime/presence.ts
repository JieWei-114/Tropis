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

export interface PresenceOptions {
  /** Origin of the Socket.IO server, e.g. http://localhost:3100. */
  url: string;
  /** `api.session` of the client this belongs to. */
  session: Session;
}

/** Who is online, by user id: active, or away (connected, tab hidden). */
export type OnlineUsers = ReadonlyMap<string, 'active' | 'away'>;

export interface Presence {
  /**
   * Counts the user as online for as long as someone is subscribed: active
   * while the tab is visible, away while it is hidden. `onChange` hears who
   * else is online in the tenant, if the user may see that; null while it is
   * not known (not connected, or not allowed).
   */
  subscribe(onChange?: (online: OnlineUsers | null) => void): () => void;
}

/**
 * Presence over Socket.IO (namespace /ws), the one thing that goes both ways.
 * What the server has to say otherwise comes over the event stream.
 *
 * Socket.IO's own reconnect is off: it stops for good when the server closed
 * the socket or refused the handshake, which is what an expired token looks
 * like. keepOpen covers those and every other end alike.
 */
export function createPresence({ url, session }: PresenceOptions): Presence {
  const listeners = new Set<(online: OnlineUsers | null) => void>();
  let online: Map<string, 'active' | 'away'> | null = null;
  let close: (() => void) | undefined;

  const publish = (next: typeof online) => {
    if (next === online) return;
    online = next;
    for (const listener of listeners) isolated(() => listener(next));
  };

  const connect = (token: string, signal: AbortSignal): Promise<Ended> =>
    new Promise((resolve) => {
      const socket = io(`${url.replace(/\/$/, '')}/ws`, {
        auth: { token },
        // Long polling first would need every request on the same pod.
        transports: ['websocket'],
        reconnection: false,
        forceNew: true,
      });
      const tellState = () => {
        const hidden =
          typeof document !== 'undefined' &&
          document.visibilityState === 'hidden';
        const state = hidden ? PresenceState.AWAY : PresenceState.ACTIVE;
        socket.emit(
          'presence.set',
          toJson(SetPresenceSchema, create(SetPresenceSchema, { state })),
        );
      };
      const end = () => {
        signal.removeEventListener('abort', end);
        if (typeof document !== 'undefined')
          document.removeEventListener('visibilitychange', tellState);
        socket.removeAllListeners();
        socket.disconnect();
        publish(null);
        resolve({});
      };
      signal.addEventListener('abort', end, { once: true });
      if (typeof document !== 'undefined')
        document.addEventListener('visibilitychange', tellState);
      socket.on('connect', tellState);
      socket.on('disconnect', end);
      socket.on('connect_error', end);
      socket.on('presence', (body: JsonValue) => {
        const update = decode(body);
        if (update) publish(applied(online, update));
      });
    });

  return {
    subscribe(onChange) {
      const listener = (users: OnlineUsers | null) => onChange?.(users);
      listeners.add(listener);
      isolated(() => listener(online));
      close ??= keepOpen(session, connect);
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
