/**
 * ZUSTAND — Presence Store
 *
 * What the open connections say, for screens far from where they are opened
 * (useRealtimeSync).
 *
 * Who is online in the tenant, as the server last said; only users who may
 * see it are told. Null while unknown (not connected, not allowed), which a
 * screen shows as nothing rather than as "offline".
 */
import { create } from 'zustand';
import type { OnlineUsers } from '../../lib/realtime';

interface PresenceState {
  /** The event stream is open, so pushes arrive and nothing needs polling. */
  streamOpen: boolean;
  setStreamOpen: (open: boolean) => void;
  online: OnlineUsers | null;
  setOnline: (online: OnlineUsers | null) => void;
}

export const usePresenceStore = create<PresenceState>()((set) => ({
  streamOpen: false,
  setStreamOpen: (streamOpen) => set({ streamOpen }),
  online: null,
  setOnline: (online) => set({ online }),
}));
