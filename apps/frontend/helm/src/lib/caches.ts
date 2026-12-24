/**
 * Service-worker caches. The precache holds the app shell and `runtime-config`
 * the public endpoints it needs to start offline; anything else is runtime
 * data that must not outlive the session that fetched it.
 */
const KEPT = ['workbox-precache', 'runtime-config'];

/** Deletes every Cache Storage entry except what the app shell starts from. */
export async function clearRuntimeCaches(): Promise<void> {
  if (typeof caches === 'undefined') return;
  try {
    const names = await caches.keys();
    await Promise.all(
      names
        .filter((name) => !KEPT.some((kept) => name.startsWith(kept)))
        .map((name) => caches.delete(name)),
    );
  } catch {
    /* Cache Storage unavailable (private mode, insecure context) */
  }
}
