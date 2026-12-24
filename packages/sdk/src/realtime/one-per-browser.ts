import type { Session } from '../auth/session';

/**
 * How a tab hears about the connection it may share. `M` is what the tab that
 * holds it says to the others, as plain data (it goes through postMessage).
 */
export interface Part<M> {
  /**
   * Opens the connection in this tab until the returned function is called.
   * `tell` passes on to the other tabs what it brings.
   */
  lead(tell: (message: M) => void): () => void;
  /** Where things stand, for a tab that has just come. */
  state(): M;
  /** What the tab that holds the connection says. */
  hear(message: M): void;
  /** Somebody signed out, or another person in: forget what was theirs. */
  forget(): void;
  /** Whether somebody looks: at this tab, or at any while it leads. */
  look?(visible: boolean): void;
}

type Message<M> =
  | { here: string; visible: boolean }
  | { from: string; to?: string; says: M };

/** How often a tab somebody looks at says that it is there. */
const HERE_MS = 20_000;
/** Without a word for this long, nobody looks at a tab any more. */
const LOOKED_AT_MS = 45_000;
/** A leading tab that does not answer within this is asleep. */
const ANSWER_MS = 3_000;

const isVisible = () =>
  typeof document === 'undefined' || document.visibilityState !== 'hidden';

function onVisibility(run: () => void): () => void {
  if (typeof document === 'undefined') return () => undefined;
  document.addEventListener('visibilitychange', run);
  return () => document.removeEventListener('visibilitychange', run);
}

/**
 * One connection per browser instead of one per tab. The tabs of one person
 * queue for a lock (Web Locks); the one that has it leads: it opens the
 * connection and passes on what it hears (BroadcastChannel). The browser gives
 * the lock to the next tab the moment the leading one closes or crashes.
 *
 * A browser may also put a tab to sleep, with its lock (Safari on a phone).
 * So a tab that comes to the front asks, and one that gets no answer takes
 * the lock away; the sleeper finds out when it wakes, and queues again.
 *
 * `name` is the connection; people are kept apart, for two tabs may for a
 * while belong to two (one signed in while the other still held a token).
 * A browser without locks or channels, a page without https, and a session
 * whose user is not known yet have a connection per tab.
 */
export function onePerBrowser<M>(
  name: string,
  session: Session,
  part: Part<M>,
): () => void {
  let user: string | null | undefined;
  let leave: (() => void) | undefined;
  const enter = () => {
    const now = session.getUserId();
    if (now === user) return; // a new token of the same person
    leave?.();
    if (user !== undefined) part.forget();
    user = now;
    leave = (now && together(`${name}:${now}`, part)) || alone(part);
  };
  const offToken = session.onTokenChange((token) => {
    if (!token) part.forget();
    enter();
  });
  enter();
  return () => {
    offToken();
    leave?.();
    part.forget();
  };
}

function alone<M>(part: Part<M>): () => void {
  const look = () => part.look?.(isVisible());
  look();
  const offVisibility = onVisibility(look);
  const stop = part.lead(() => undefined);
  return () => {
    offVisibility();
    stop();
  };
}

/** Undefined when this browser cannot. */
function together<M>(name: string, part: Part<M>): (() => void) | undefined {
  const locks = globalThis.navigator?.locks as LockManager | undefined;
  let channel: BroadcastChannel;
  try {
    if (!locks) return undefined;
    channel = new BroadcastChannel(name);
  } catch {
    return undefined; // no such thing, or storage is blocked
  }

  const tab = crypto.randomUUID();
  let left = false;
  /** Set while this tab leads. */
  let leading: { id: string; stop: () => void } | undefined;
  /** Whom this tab hears, and whom no longer: a word may arrive late. */
  let leader: string | undefined;
  const retired = new Set<string>();
  /** When each other tab last said that somebody looks at it. */
  const looked = new Map<string, number>();
  let waiting = new AbortController();
  let release: (() => void) | undefined;
  let unanswered: ReturnType<typeof setTimeout> | undefined;

  const post = (message: Message<M>) => {
    if (!left) channel.postMessage(message);
  };
  const look = () => {
    const since = Date.now() - LOOKED_AT_MS;
    for (const [id, at] of looked) if (at < since) looked.delete(id);
    part.look?.(isVisible() || looked.size > 0);
  };

  const lead = () => {
    clearTimeout(unanswered);
    unanswered = undefined;
    const id = crypto.randomUUID();
    look();
    const stop = part.lead((says) => post({ from: id, says }));
    leading = { id, stop };
    post({ from: id, says: part.state() });
  };
  const stopLeading = () => {
    leading?.stop();
    leading = undefined;
    looked.clear();
  };

  /** Leads for as long as this tab has the lock. */
  const hold = async (options: LockOptions) => {
    let had = false;
    try {
      await locks.request(name, options, () => {
        if (left) return;
        had = true;
        lead();
        return new Promise<void>((resolve) => (release = resolve));
      });
    } catch {
      if (left) return;
      if (had) {
        // Another tab took it, since this one slept.
        stopLeading();
        queue();
        sayHere();
      } else if (!options.signal?.aborted) {
        lead(); // there are no locks to be had here at all
      }
    }
  };
  /** Waits for its turn. */
  const queue = () => {
    waiting = new AbortController();
    void hold({ signal: waiting.signal });
  };
  /** Does not wait. */
  const takeOver = () => {
    unanswered = undefined;
    if (left || leading) return;
    waiting.abort();
    void hold({ steal: true });
  };

  const sayHere = () => {
    if (leading) return look();
    const visible = isVisible();
    post({ here: tab, visible });
    if (visible) unanswered ??= setTimeout(takeOver, ANSWER_MS);
  };
  channel.onmessage = ({ data }: MessageEvent<Message<M>>) => {
    if ('here' in data) {
      if (!leading) return;
      if (data.visible) looked.set(data.here, Date.now());
      else looked.delete(data.here);
      look();
      post({ from: leading.id, to: data.here, says: part.state() });
      return;
    }
    const { from, to, says } = data;
    if (leading || retired.has(from) || (to && to !== tab)) return;
    clearTimeout(unanswered);
    unanswered = undefined;
    const isNew = from !== leader;
    if (isNew && leader) retired.add(leader);
    leader = from;
    part.hear(says);
    if (isNew) sayHere(); // it does not know yet who looks
  };

  const offVisibility = onVisibility(sayHere);
  const timer = setInterval(() => {
    if (leading || isVisible()) sayHere();
  }, HERE_MS);
  queue();
  sayHere();

  return () => {
    if (!leading) post({ here: tab, visible: false });
    left = true;
    clearInterval(timer);
    clearTimeout(unanswered);
    offVisibility();
    waiting.abort();
    stopLeading();
    release?.();
    channel.close();
  };
}
