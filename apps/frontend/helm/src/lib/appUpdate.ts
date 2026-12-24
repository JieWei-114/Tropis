/**
 * Which version of the app this is, whether the server still works with it,
 * and how each platform gets a newer one.
 */
import { useSyncExternalStore } from 'react';
import type { ClientIdentity } from '@tropis/sdk';
import { platform } from './native';

const listeners = new Set<() => void>();
let tooOld = false;

/** Sent with every call; the server answers CLIENT_TOO_OLD to an old one. */
export const client: ClientIdentity = {
  version: `${platform()}@${import.meta.env.VITE_APP_VERSION}`,
  onTooOld: () => {
    tooOld = true;
    listeners.forEach((changed) => changed());
  },
};

/** Whether the server refused this version. It stays so until the app is new. */
export const useTooOld = () =>
  useSyncExternalStore(
    (changed) => {
      listeners.add(changed);
      return () => void listeners.delete(changed);
    },
    () => tooOld,
  );

/**
 * Loads the console from the server. A plain reload is answered by the service
 * worker, from the files of the version that is too old.
 */
export async function reloadFresh(): Promise<void> {
  try {
    const workers = await navigator.serviceWorker?.getRegistrations();
    await Promise.all((workers ?? []).map((worker) => worker.unregister()));
  } catch {
    /* no service workers here (private mode, insecure context) */
  }
  window.location.reload();
}
