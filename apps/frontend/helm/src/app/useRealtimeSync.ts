import { useEffect, useRef } from 'react';
import { eventStream, presence, type RealtimeEvent } from '../lib/realtime';
import { queryClient, queryKeys } from '../state/tanstack/queryClient';
import { usePresenceStore } from '../state/zustand/presenceStore';

/**
 * While signed in: keeps the cached data in step with what the server pushes,
 * and knows who is online. A push says "this changed", not what it is now, so
 * it refetches from the API, which stays the source of truth. A reconnect
 * needs nothing: the stream resumes where it was, and says `resync` when it
 * could not, which refetches every query on screen. Returns whether the
 * stream is open, for the live badge.
 */
export function useRealtimeSync(
  authed: boolean,
  onEvent: (e: RealtimeEvent) => void,
): boolean {
  const open = usePresenceStore((s) => s.streamOpen);
  // The latest handler, read at delivery: a new one (a language switch
  // re-creates it) must not reopen the stream.
  const eventHandler = useRef(onEvent);
  useEffect(() => {
    eventHandler.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    if (!authed) return;
    const { setOnline, setStreamOpen } = usePresenceStore.getState();
    const refetch = (queryKey: readonly string[]) =>
      void queryClient.invalidateQueries({ queryKey });
    const offEvents = eventStream.subscribe((e) => {
      switch (e.payload.case) {
        case 'userCreated':
          refetch(queryKeys.users.all());
          refetch(queryKeys.workflows.all()); // their onboarding starts now
          break;
        case 'userUpdated':
          refetch(queryKeys.users.all());
          refetch(queryKeys.me()); // one's own account, roles included
          break;
        case 'resync':
          void queryClient.invalidateQueries({ refetchType: 'active' });
          break;
      }
      eventHandler.current(e);
    }, setStreamOpen);
    const offPresence = presence.subscribe(setOnline);
    return () => {
      offEvents();
      offPresence();
      setStreamOpen(false);
      setOnline(null);
    };
  }, [authed]);

  return open;
}
