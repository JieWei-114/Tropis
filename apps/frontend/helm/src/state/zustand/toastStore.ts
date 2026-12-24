/**
 * ZUSTAND — Toast Store
 *
 * Global notification queue. Any service/component can push a toast
 * without needing to pass callbacks down the tree.
 *
 * Held in a store rather than local state because the callers are spread
 * across the tree (App.tsx → UsersPage → UserModal → …) and prop-drilling
 * `push` down every one of those levels couples them all to toasting.
 */

import { create } from 'zustand';
import { devtools } from 'zustand/middleware';

export interface Toast {
  id: string;
  type: 'success' | 'info' | 'warning' | 'error';
  title: string;
  message?: string;
  /** What it is about. One toast per key: a later one takes its place. */
  key?: string;
}

/*
 * What someone does here also comes back over the realtime channel, for
 * everyone else. The same key on both keeps it from being told twice.
 */
export const createdKey = (userId: string) => `created:${userId}`;
export const savedKey = (userId: string) => `saved:${userId}`;

interface ToastState {
  toasts: Toast[];
  push: (toast: Omit<Toast, 'id'>) => void;
  /** For what the server tells: dropped when a toast with its key is up. */
  announce: (toast: Omit<Toast, 'id'>) => void;
  dismiss: (id: string) => void;
  clear: () => void;
}

let _seq = 0;

export const useToastStore = create<ToastState>()(
  devtools(
    (set, get) => ({
      toasts: [],

      push: (toast) =>
        set(
          (state) => ({
            toasts: [
              ...state.toasts.filter((t) => !t.key || t.key !== toast.key),
              { ...toast, id: `t-${++_seq}` },
            ].slice(-5),
          }),
          false,
          'toast/push',
        ),

      announce: (toast) => {
        if (toast.key && get().toasts.some((t) => t.key === toast.key)) return;
        get().push(toast);
      },

      dismiss: (id) =>
        set(
          (state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }),
          false,
          'toast/dismiss',
        ),

      clear: () => set({ toasts: [] }, false, 'toast/clear'),
    }),
    { name: 'ToastStore' },
  ),
);
