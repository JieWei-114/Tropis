import { useEffect, useRef, useState } from 'react';
import { connectWs, type WsEvent } from '../lib/websocket';
import { queryClient, queryKeys } from '../state/tanstack/queryClient';

/**
 * Keeps the socket open while signed in and keeps the cached data in step
 * with it. A push says "this changed", not what it is now, so it refetches
 * from the API, which stays the source of truth: a user event refetches the
 * users queries, and a reconnect (not the first connect) refetches every
 * query on screen, because whatever was pushed while the socket was down is
 * lost. Returns whether the socket is connected, for the live badge.
 */
export function useRealtimeSync(
  authed: boolean,
  onEvent: (e: WsEvent) => void,
): boolean {
  const [connected, setConnected] = useState(false);
  // The latest handler, read at delivery: a new one (a language switch
  // re-creates it) must not reopen the socket.
  const eventHandler = useRef(onEvent);
  useEffect(() => {
    eventHandler.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    if (!authed) return;
    let up = false;
    let everUp = false;
    const disconnect = connectWs(
      (e) => {
        if (e.name === 'user.created' || e.name === 'user.updated') {
          void queryClient.invalidateQueries({
            queryKey: queryKeys.users.all(),
          });
        }
        eventHandler.current(e);
      },
      (now) => {
        if (now && !up && everUp) {
          void queryClient.invalidateQueries({ refetchType: 'active' });
        }
        up = now;
        everUp ||= now;
        setConnected(now);
      },
    );
    return () => {
      disconnect();
      setConnected(false);
    };
  }, [authed]);

  return connected;
}
