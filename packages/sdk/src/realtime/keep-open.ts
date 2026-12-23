import type { Session } from '../auth/session';

/** How one connection ended. */
export interface Ended {
  /** The server refused the token, whatever its expiry says. */
  unauthorized?: boolean;
  /** What the server asked to wait (Retry-After). */
  retryAfterMs?: number;
}

const RETRY_BASE_MS = 2_000;
const RETRY_MAX_MS = 30_000;
/** A connection that lasted this long worked, so the next failure is a first. */
const STABLE_MS = 10_000;

/**
 * Keeps one connection open for as long as someone is signed in, until the
 * returned function is called. `open` resolves when its connection has ended.
 *
 * It never gives up. Between two attempts it waits up to 30 s, longer each
 * time and half of it at random, so the clients of a restarted server do not
 * all come back in the same second. The network or the tab coming back, or a
 * new token, ends the wait at once. Without a valid token it refreshes the
 * session first: an idle tab has nobody else doing that. A session that is
 * over leaves it waiting for the next sign-in.
 */
export function keepOpen(
  session: Session,
  open: (token: string, signal: AbortSignal) => Promise<Ended>,
): () => void {
  let stopped = false;
  let wake: (() => void) | undefined;
  let current: AbortController | undefined;

  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = Number.isFinite(ms) ? setTimeout(done, ms) : undefined;
      function done() {
        clearTimeout(timer);
        wake = undefined;
        resolve();
      }
      wake = done;
    });

  const run = async () => {
    let attempt = 0;
    let refused: string | null = null;
    while (!stopped) {
      let token = session.getToken();
      if (!token || token === refused) {
        const result = await session.refresh.outcome();
        if (stopped) return;
        if (result.status === 'ended') {
          await pause(Infinity);
          continue;
        }
        token = result.status === 'refreshed' ? result.token : null;
      }
      let ended: Ended = {};
      if (token) {
        const since = Date.now();
        current = new AbortController();
        ended = await open(token, current.signal).catch(() => ({}));
        if (stopped) return;
        if (Date.now() - since >= STABLE_MS) attempt = 0;
        // The first refusal goes straight to a refresh; one of the refreshed
        // token too means refreshing is not the answer, so it backs off.
        if (ended.unauthorized && refused === null) {
          refused = token;
          continue;
        }
        refused = null;
      }
      const cap = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempt++);
      await pause(
        Math.max(ended.retryAfterMs ?? 0, cap / 2 + (Math.random() * cap) / 2),
      );
    }
  };

  const wakeUp = () => wake?.();
  const onVisible = () => {
    if (document.visibilityState === 'visible') wakeUp();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('online', wakeUp);
    document.addEventListener('visibilitychange', onVisible);
  }
  const offToken = session.onTokenChange((token) => {
    if (token) wakeUp();
    // Signed out: what is open belongs to who left.
    else current?.abort();
  });
  void run();

  return () => {
    stopped = true;
    current?.abort();
    wakeUp();
    offToken();
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', wakeUp);
      document.removeEventListener('visibilitychange', onVisible);
    }
  };
}
