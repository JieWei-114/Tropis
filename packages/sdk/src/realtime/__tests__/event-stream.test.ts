import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEventStream, type EventStream } from '../event-stream';
import type { RealtimeEvent } from '../index';
import { jwt } from '../../auth/__tests__/storage';
import { lockManager } from './lock-manager';
import { sessionDouble } from './session-double';

const note = (id: string, message: string) =>
  `id: ${id}\ndata: ${JSON.stringify({ id, notification: { message } })}\n\n`;

// Against a real HTTP server: what is under test is the reading of a stream.
describe('createEventStream', () => {
  let server: Server;
  let baseUrl: string;
  let requests: { req: IncomingMessage; res: ServerResponse }[];
  let refuseWith: number | undefined;
  let stream: EventStream;
  let double: ReturnType<typeof sessionDouble>;
  let events: RealtimeEvent[];
  const offs: (() => void)[] = [];

  beforeEach(async () => {
    requests = [];
    refuseWith = undefined;
    events = [];
    server = createServer((req, res) => {
      requests.push({ req, res });
      res.writeHead(refuseWith ?? 200, { 'Content-Type': 'text/event-stream' });
      if (refuseWith) res.end();
      else res.flushHeaders();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    double = sessionDouble();
    stream = createEventStream({ baseUrl, session: double.session });
    // The waits between attempts are keepOpen's own test.
    vi.spyOn(Math, 'random').mockReturnValue(-0.98);
  });
  afterEach(async () => {
    offs.splice(0).forEach((off) => off());
    vi.restoreAllMocks();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  const subscribe = (onStatus?: (open: boolean) => void) => {
    const off = stream.subscribe((e) => events.push(e), onStatus);
    offs.push(off);
    return off;
  };
  const nth = async (n: number) => {
    await vi.waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(n));
    return requests[n - 1]!;
  };
  const messages = () =>
    events.map(({ payload }) =>
      payload.case === 'notification' ? payload.value.message : payload.case,
    );

  it('delivers typed events and skips what it does not know', async () => {
    const warn = vi.spyOn(console, 'warn').mockReturnValue();
    subscribe();
    const { req, res } = await nth(1);
    expect(req.url).toBe('/api/realtime/events');
    expect(req.headers).toMatchObject({
      authorization: `Bearer ${double.session.getToken()}`,
      traceparent: expect.stringMatching(/^00-/) as string,
    });
    res.write('data: {"id":"0","addedLater":{}}\n\ndata: nonsense\n\n');
    // One character over two bytes, cut in the middle.
    const bytes = Buffer.from(note('1', 'olá'));
    const cut = bytes.indexOf('á') + 1;
    res.write(bytes.subarray(0, cut));
    await new Promise((r) => setTimeout(r, 20));
    res.write(bytes.subarray(cut));
    await vi.waitFor(() => expect(messages()).toEqual(['olá']));
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('resumes from the last position, also one that came without an event', async () => {
    const statuses: boolean[] = [];
    subscribe((open) => statuses.push(open));
    const first = await nth(1);
    expect(first.req.headers['last-event-id']).toBeUndefined();
    first.res.write(`${note('5', 'a')}id: 9\n\n`);
    await vi.waitFor(() => expect(messages()).toEqual(['a']));
    first.res.end();

    const second = await nth(2);
    expect(second.req.headers['last-event-id']).toBe('9');
    second.res.write(note('10', 'b'));
    await vi.waitFor(() => expect(messages()).toEqual(['a', 'b']));
    expect(statuses).toEqual([false, true, false, true]);
  });

  it('asks for a refetch when it broke before it had a position', async () => {
    subscribe();
    const first = await nth(1);
    await new Promise((r) => setTimeout(r, 20));
    first.res.end();
    await nth(2);
    await vi.waitFor(() => expect(messages()).toEqual(['resync']));
  });

  // Reproduces the gap: only a stream that had been open counted, so what
  // changed until the first one opened never showed.
  it('asks for a refetch when the first attempt failed', async () => {
    refuseWith = 503;
    subscribe();
    await nth(1);
    refuseWith = undefined;
    await nth(2);
    await vi.waitFor(() => expect(messages()).toEqual(['resync']));
  });

  it('refreshes a refused token and connects again', async () => {
    refuseWith = 401;
    double.outcome.mockImplementation(() => {
      refuseWith = undefined;
      return Promise.resolve({ status: 'refreshed', token: 'fresh' });
    });
    subscribe();
    const second = await nth(2);
    expect(second.req.headers.authorization).toBe('Bearer fresh');
  });

  it('shares one stream, and closes it after the last subscriber', async () => {
    const offA = subscribe();
    const offB = subscribe();
    const { req, res } = await nth(1);
    const closed = vi.fn();
    req.on('close', closed);
    res.on('close', closed);
    offA();
    res.write(note('1', 'still open'));
    await vi.waitFor(() => expect(messages()).toEqual(['still open']));
    offB();
    await vi.waitFor(() => expect(closed).toHaveBeenCalled());
    expect(requests).toHaveLength(1);
  });

  it('gives the next user nothing of the position of the one who left', async () => {
    subscribe();
    const { res } = await nth(1);
    res.write(note('5', 'a'));
    await vi.waitFor(() => expect(events).toHaveLength(1));
    double.session.clearToken();
    await vi.waitFor(() => expect(double.outcome).toHaveBeenCalled());
    double.session.setToken(sessionDouble().session.getToken()!);
    const second = await nth(2);
    expect(second.req.headers['last-event-id']).toBeUndefined();
  });

  it('is one stream over two tabs, and loses nothing when the first closes', async () => {
    vi.stubGlobal('navigator', { locks: lockManager() });
    double = sessionDouble(jwt(600, { sub: 'ann' }));
    const tab = () => {
      const heard: string[] = [];
      const off = createEventStream({
        baseUrl,
        session: double.session,
      }).subscribe(
        ({ payload }) =>
          heard.push(
            payload.case === 'notification'
              ? payload.value.message
              : String(payload.case),
          ),
        (open) => heard.push(open ? 'open' : 'closed'),
      );
      offs.push(off);
      return { heard, off };
    };
    try {
      const first = tab();
      const { res } = await nth(1);
      const second = tab();
      await vi.waitFor(() => expect(second.heard).toEqual(['closed', 'open']));
      res.write(note('7', 'a'));
      await vi.waitFor(() => expect(second.heard.at(-1)).toBe('a'));
      expect(requests).toHaveLength(1);

      first.off();
      const taken = await nth(2);
      expect(taken.req.headers['last-event-id']).toBe('7');
      taken.res.write(note('8', 'b'));
      await vi.waitFor(() =>
        expect(second.heard).toEqual(['closed', 'open', 'a', 'b']),
      );
      expect(first.heard).toEqual(['closed', 'open', 'a']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('opens a stream again that went silent', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      subscribe();
      const until = async (n: number) => {
        while (requests.length < n) await new Promise((r) => setImmediate(r));
        for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
      };
      await until(1);
      await vi.advanceTimersByTimeAsync(44_000);
      requests[0]!.res.write('id: 1\n\n');
      for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
      await vi.advanceTimersByTimeAsync(44_000);
      expect(requests).toHaveLength(1); // the byte at 44 s counted
      await vi.advanceTimersByTimeAsync(3_000);
      await until(2);
      expect(requests).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
