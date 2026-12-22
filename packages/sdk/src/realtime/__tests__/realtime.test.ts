import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (...args: unknown[]) => void;

/** Stands in for a socket.io-client Socket: records handlers and calls. */
class FakeSocket {
  connected = false;
  active = true;
  readonly handlers = new Map<string, Handler[]>();
  readonly connect = vi.fn(() => this);
  readonly disconnect = vi.fn(() => this);
  readonly emit = vi.fn();
  on(event: string, handler: Handler) {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]);
    return this;
  }
  removeAllListeners() {
    this.handlers.clear();
    return this;
  }
  fire(event: string, ...args: unknown[]) {
    for (const handler of this.handlers.get(event) ?? []) handler(...args);
  }
}

const sockets: FakeSocket[] = [];
const io = vi.hoisted(() => vi.fn());
vi.mock('socket.io-client', () => ({ io }));

async function load() {
  vi.resetModules();
  return import('../index');
}

describe('connectRealtime', () => {
  let win: EventTarget;
  let doc: EventTarget & { visibilityState: string };

  beforeEach(() => {
    vi.useFakeTimers();
    sockets.length = 0;
    io.mockImplementation(() => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    });
    win = new EventTarget();
    doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', doc);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  // Reproduces the gap: reconnectionAttempts was 10, after which the socket
  // stayed dead until the next login.
  it('sets no limit on reconnection attempts', async () => {
    const { connectRealtime } = await load();
    connectRealtime({ url: 'http://api', token: 't' }, vi.fn());
    const options = io.mock.calls[0][1] as Record<string, unknown>;
    expect(options).not.toHaveProperty('reconnectionAttempts');
    expect(options.reconnectionDelayMax).toBe(30_000);
  });

  it('reconnects after the server closed the socket, which socket.io does not', async () => {
    const { connectRealtime } = await load();
    connectRealtime({ url: 'http://api', token: 't' }, vi.fn());
    const [socket] = sockets;

    socket.fire('disconnect', 'io server disconnect');
    expect(socket.connect).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(socket.connect).toHaveBeenCalledTimes(1);
  });

  it('retries a refused handshake, reading the token again', async () => {
    const { connectRealtime } = await load();
    let token: string | null = 'expired';
    connectRealtime({ url: 'http://api', token: () => token }, vi.fn());
    const [socket] = sockets;

    socket.active = false;
    socket.fire('connect_error', new Error('unauthorized'));
    token = null; // signed out meanwhile: nothing to present, so no retry
    await vi.advanceTimersByTimeAsync(30_000);
    expect(socket.connect).not.toHaveBeenCalled();

    token = 'fresh';
    socket.fire('connect_error', new Error('unauthorized'));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(socket.connect).toHaveBeenCalledTimes(1);
  });

  it('retries at once when the browser comes back online or to the tab', async () => {
    const { connectRealtime } = await load();
    connectRealtime({ url: 'http://api', token: 't' }, vi.fn());
    const [socket] = sockets;

    win.dispatchEvent(new Event('online'));
    expect(socket.connect).toHaveBeenCalledTimes(1);

    doc.dispatchEvent(new Event('visibilitychange'));
    expect(socket.connect).toHaveBeenCalledTimes(2);

    socket.connected = true;
    win.dispatchEvent(new Event('online'));
    expect(socket.connect).toHaveBeenCalledTimes(2);
  });

  // Reproduces the gap: an idle tab's token expired, the server dropped the
  // socket, and every reconnect presented no token because nothing refreshed.
  it('refreshes the session before reconnecting without a valid token', async () => {
    const { connectRealtime } = await load();
    let token: string | null = 't';
    const refresh = vi.fn(() => {
      token = 'fresh';
      return Promise.resolve(true);
    });
    connectRealtime(
      { url: 'http://api', token: () => token, refresh },
      vi.fn(),
    );
    const [socket] = sockets;

    token = null; // expired
    socket.fire('disconnect', 'io server disconnect');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(socket.connect).toHaveBeenCalledTimes(1);
  });

  it('stays down when the refresh finds no session', async () => {
    const { connectRealtime } = await load();
    let token: string | null = 't';
    const refresh = vi.fn(() => Promise.reject(new Error('signed out')));
    connectRealtime(
      { url: 'http://api', token: () => token, refresh },
      vi.fn(),
    );
    const [socket] = sockets;

    token = null;
    socket.fire('disconnect', 'io server disconnect');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(socket.connect).not.toHaveBeenCalled();
  });

  // Reproduces the gap: one throwing subscriber stopped the others.
  it('delivers an event to every subscriber even when one throws', async () => {
    const { connectRealtime } = await load();
    const healthy = vi.fn();
    connectRealtime({ url: 'http://api', token: 't' }, () => {
      throw new Error('broken toast');
    });
    connectRealtime({ url: 'http://api', token: 't' }, healthy);
    sockets[0].fire('user.created', { userId: 'u1', name: 'Alice' });
    expect(healthy).toHaveBeenCalledWith({
      name: 'user.created',
      data: { userId: 'u1', name: 'Alice' },
    });
  });

  // Reproduces the gap: payloads were cast, not checked, so a backend a
  // version ahead could hand the app a shape it then crashed on.
  it('drops a push that does not match its contract', async () => {
    const { connectRealtime } = await load();
    const onEvent = vi.fn();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    connectRealtime({ url: 'http://api', token: 't' }, onEvent);

    sockets[0].fire('analytics.event', { eventId: 'e1' }); // fields missing
    expect(onEvent).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalled();
  });

  // Reproduces the gap: the live badge was read once, a second after
  // connecting, and never updated.
  it('reports the connection state now and on every change', async () => {
    const { connectRealtime } = await load();
    const onStatus = vi.fn();
    connectRealtime({ url: 'http://api', token: 't', onStatus }, vi.fn());
    const [socket] = sockets;

    socket.fire('connect');
    socket.fire('disconnect', 'transport close');
    expect(onStatus.mock.calls.map(([connected]) => connected)).toEqual([
      false,
      true,
      false,
    ]);
  });

  it('stops retrying and listening once the last subscriber leaves', async () => {
    const { connectRealtime } = await load();
    const stop = connectRealtime({ url: 'http://api', token: 't' }, vi.fn());
    const [socket] = sockets;

    socket.fire('disconnect', 'io server disconnect');
    stop();
    await vi.advanceTimersByTimeAsync(30_000);
    win.dispatchEvent(new Event('online'));
    expect(socket.connect).not.toHaveBeenCalled();
    expect(socket.disconnect).toHaveBeenCalled();
  });
});
