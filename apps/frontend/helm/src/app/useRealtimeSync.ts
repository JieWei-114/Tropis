import { useEffect, useEffectEvent } from 'react';
import { userKeys } from '../features/users/api/keys';
import { onboardingKeys } from '../features/onboarding/api/keys';
import { eventStream, presence, type RealtimeEvent } from '../lib/realtime';
import { recordEvent } from '../lib/telemetry';
import { queryClient } from '../state/tanstack/queryClient';
import { meQuery } from '../state/tanstack/usePermissions';
import { usePresenceStore } from '../state/zustand/presenceStore';

/**
 * Mounted while signed in: keeps the cached data in step with what the server pushes,
 * and knows who is online. A push says "this changed", not what it is now, so
 * it refetches from the API, which stays the source of truth. A reconnect
 * needs nothing: the stream resumes where it was, and says `resync` when it
 * could not, which refetches every query on screen but the ones that say
 * otherwise (`meta.resync`). Returns whether the
 * stream is open, for the live badge.
 */
export function useRealtimeSync(onEvent: (e: RealtimeEvent) => void): boolean {
  const open = usePresenceStore((s) => s.streamOpen);
  // A new handler (a language switch re-creates it) must not reopen the stream.
  const deliver = useEffectEvent(onEvent);

  useEffect(() => {
    const { setOnline, setStreamOpen } = usePresenceStore.getState();
    const refetch = (queryKey: readonly string[]) =>
      void queryClient.invalidateQueries({ queryKey });
    const offEvents = eventStream.subscribe((e) => {
      switch (e.payload.case) {
        case 'userCreated':
          refetch(userKeys.all());
          refetch(onboardingKeys.all()); // their onboarding starts now
          break;
        case 'userUpdated':
          refetch(userKeys.all());
          refetch(meQuery.queryKey); // one's own account, roles included
          break;
        case 'resync':
          void queryClient.invalidateQueries({
            refetchType: 'active',
            predicate: ({ meta }) => meta?.resync !== false,
          });
          break;
      }
      deliver(e);
    }, setStreamOpen);
    const offPresence = presence.subscribe(setOnline);
    // How much of the time somebody looks at live data it really is live. A
    // browser without a network, or in the background, says nothing about us.
    const sample = setInterval(() => {
      if (document.visibilityState !== 'visible' || !navigator.onLine) return;
      const { streamOpen } = usePresenceStore.getState();
      recordEvent({ name: 'console.live', open: streamOpen });
    }, 60_000);
    return () => {
      offEvents();
      offPresence();
      clearInterval(sample);
      setStreamOpen(false);
      setOnline(null);
    };
  }, []);

  return open;
}
