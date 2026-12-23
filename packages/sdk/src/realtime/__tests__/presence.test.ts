import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPresence, type OnlineUsers } from '../presence';
import { sessionDouble } from './session-double';

type Handler = (...args: unknown[]) => void;

/** Stands in for a socket.io-client Socket: records handlers and calls. */
class FakeSocket {
  private readonly handlers = new Map<string, Handler>();
  readonly disconnect = vi.fn();
  readonly emit = vi.fn();
  on(event: string, handler: Handler) {
    this.handlers.set(event, handler);
  }
  removeAllListeners() {
    this.handlers.clear();
  }
  fire(event: string, ...args: unknown[]) {
    this.handlers.get(event)?.(...args);
  }
}

const io = vi.hoisted(() => vi.fn());
vi.mock('socket.io-client', () => ({ io }));

const seen = (online: OnlineUsers | null | undefined) =>
  online && Object.fromEntries(online);

describe('createPresence', () => {
  let sockets: FakeSocket[];
  let doc: EventTarget & { visibilityState: string };

  beforeEach(() => {
    vi.useFakeTimers();
    sockets = [];
    io.mockReset().mockImplementation(() => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    });
    doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('document', doc);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('says whether the tab is visible, on connect and on each change', async () => {
    const { session } = sessionDouble();
    createPresence({ url: 'http://api/', session }).subscribe();
    await vi.advanceTimersByTimeAsync(0);
    expect(io).toHaveBeenCalledWith(
      'http://api/ws',
      expect.objectContaining({ auth: { token: session.getToken() } }),
    );
    sockets[0].fire('connect');
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(sockets[0].emit.mock.calls).toEqual([
      ['presence.set', { state: 'PRESENCE_STATE_ACTIVE' }],
      ['presence.set', { state: 'PRESENCE_STATE_AWAY' }],
    ]);
  });

  it('keeps who is online from a snapshot and the changes after it', async () => {
    const onChange = vi.fn<(online: OnlineUsers | null) => void>();
    const { session } = sessionDouble();
    createPresence({ url: 'http://api', session }).subscribe(onChange);
    await vi.advanceTimersByTimeAsync(0);
    const user = (userId: string, state: string) => ({
      userId,
      state: `PRESENCE_STATE_${state}`,
    });
    const [socket] = sockets;
    socket.fire('presence', {
      snapshot: true,
      users: [user('a', 'ACTIVE'), user('b', 'AWAY')],
    });
    socket.fire('presence', {
      users: [user('a', 'OFFLINE'), user('c', 'ACTIVE')],
    });
    expect(onChange.mock.calls.map(([online]) => seen(online))).toEqual([
      null,
      { a: 'active', b: 'away' },
      { b: 'away', c: 'active' },
    ]);
    // Not connected: what it knew may be wrong by now.
    socket.fire('disconnect', 'transport close');
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  // Socket.IO stops for good in both cases.
  it.each(['disconnect', 'connect_error'])(
    'connects again after a %s the server caused',
    async (event) => {
      const { session } = sessionDouble();
      createPresence({ url: 'http://api', session }).subscribe();
      await vi.advanceTimersByTimeAsync(0);
      sockets[0].fire(event, 'io server disconnect');
      expect(sockets[0].disconnect).toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(sockets).toHaveLength(2);
    },
  );
});
