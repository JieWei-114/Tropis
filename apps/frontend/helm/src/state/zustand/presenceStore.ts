/**
 * ZUSTAND — Presence Store
 *
 * Who is online in the tenant, as the server last said; only users who may
 * see it are told. Null while unknown (not connected, not allowed), which a
 * screen shows as nothing rather than as "offline".
 */
import { create } from 'zustand';
import type { OnlineUsers } from '../../lib/realtime';

interface PresenceState {
  online: OnlineUsers | null;
  setOnline: (online: OnlineUsers | null) => void;
}

export const usePresenceStore = create<PresenceState>()((set) => ({
  online: null,
  setOnline: (online) => set({ online }),
}));
