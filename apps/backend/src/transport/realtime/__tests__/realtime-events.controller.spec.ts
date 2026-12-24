import { flagsWithout } from '../../../infrastructure/flags/__tests__/flags-with';
import { toTenantId } from '../../../kernel/keyspace';
import type { RealtimePayload } from '../../../infrastructure/realtime/realtime.port';
import {
  eventually,
  startRealtimeApp,
  tokenOf,
  type RealtimeApp,
} from './realtime-app';

const ACME = toTenantId('acme');
const note = (message: string): RealtimePayload => ({
  case: 'notification',
  value: { message },
});

describe('GET /realtime/events', () => {
  let t: RealtimeApp;
  const aborts: AbortController[] = [];

  beforeEach(async () => {
    t = await startRealtimeApp();
  });
  afterEach(async () => {
    aborts.splice(0).forEach((a) => a.abort());
    t.connections.closeAll();
    await t.app.close();
  });

  /** Opens the stream; `text()` is everything received so far. */
  const open = async (token?: string, lastEventId?: string) => {
    const abort = new AbortController();
    aborts.push(abort);
    const res = await fetch(`${t.url}/realtime/events`, {
      signal: abort.signal,
      headers: {
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(lastEventId && { 'Last-Event-ID': lastEventId }),
      },
    });
    let text = '';
    let done = false;
    if (res.ok) {
      void (async () => {
        const decoder = new TextDecoder();
        for await (const chunk of res.body!) {
          text += decoder.decode(chunk as Uint8Array, { stream: true });
        }
      })()
        .catch(() => undefined)
        .finally(() => (done = true));
    }
    return {
      res,
      abort,
      text: () => text,
      ended: () => done,
      messages: () =>
        [...text.matchAll(/^data: (.*)$/gm)].map(
          ([, data]) =>
            (JSON.parse(data) as { notification?: { message: string } })
              .notification?.message ?? 'resync',
        ),
      lastId: () => [...text.matchAll(/^id: (.*)$/gm)].at(-1)?.[1],
    };
  };

  it('opens no stream while the event stream is switched off', async () => {
    t.flags.isOn.mockImplementation(flagsWithout('event-stream').isOn);
    const { res } = await open(tokenOf(ACME, 'u1'));
    expect(res.ok).toBe(false);
    expect(t.audit.record).not.toHaveBeenCalled();
  });

  // Reproduces the gap: a client that left while it was let in kept its place
  // among the connections until the token ran out.
  it('keeps nothing for a caller who left before the stream began', async () => {
    let answer!: (on: boolean) => void;
    t.flags.isOn.mockImplementation(
      () => new Promise<boolean>((r) => (answer = r)),
    );
    const admit = jest.spyOn(t.connections, 'admit');
    const abort = new AbortController();
    const gone = fetch(`${t.url}/realtime/events`, {
      signal: abort.signal,
      headers: { Authorization: `Bearer ${tokenOf(ACME, 'u1')}` },
    }).catch(() => undefined);
    await eventually(() => t.flags.isOn.mock.calls.length > 0);
    abort.abort();
    await gone;
    await new Promise((r) => setTimeout(r, 50));

    answer(true);
    await new Promise((r) => setTimeout(r, 50));
    expect(admit).not.toHaveBeenCalled();
  });

  it('refuses a caller without a valid token', async () => {
    expect((await open()).res.status).toBe(401);
    expect((await open('nonsense')).res.status).toBe(401);
  });

  it('streams what is for the caller, unbuffered and uncached', async () => {
    const stream = await open(tokenOf('acme', 'ada'));
    expect(stream.res.headers.get('content-type')).toMatch(
      /^text\/event-stream/,
    );
    expect(stream.res.headers.get('cache-control')).toContain('no-cache');
    expect(stream.res.headers.get('x-accel-buffering')).toBe('no');

    await t.feed.publishToUser(ACME, 'bob', note('for bob'));
    await t.feed.publishToUser(ACME, 'ada', note('line\nbreak'));

    await eventually(() => stream.messages().length > 0);
    expect(stream.messages()).toEqual(['line\nbreak']);
  });

  it('resumes after Last-Event-ID, a position given even when nothing was sent', async () => {
    const first = await open(tokenOf('acme', 'ada'));
    await eventually(() => first.lastId() !== undefined);
    first.abort.abort();
    await t.feed.publishToTenant(ACME, note('missed'));

    const back = await open(tokenOf('acme', 'ada'), first.lastId());
    await eventually(() => back.messages().length > 0);
    expect(back.messages()).toEqual(['missed']);
    // Ends on the newest position, so the next resume starts there.
    const { position } = await t.feed.subscribe(
      ACME,
      { rooms: [] },
      () => undefined,
    );
    await eventually(() => back.lastId() === position);
  });

  it('answers 503, not an empty stream, when the feed cannot be read', async () => {
    jest.spyOn(t.feed, 'subscribe').mockRejectedValue(new Error('redis down'));
    const { res } = await open(tokenOf('acme', 'ada'));
    expect(res.status).toBe(503);
    // Nothing stays counted: the user could otherwise lock themselves out.
    jest.restoreAllMocks();
    for (let i = 0; i < 10; i++) {
      expect((await open(tokenOf('acme', 'ada'))).res.status).toBe(200);
    }
  });

  it('frees the connection of a client that left', async () => {
    const token = tokenOf('acme', 'ada');
    for (let i = 0; i < 10; i++) await open(token);
    expect((await open(token)).res.status).toBe(429);
    aborts[0].abort();
    await new Promise((r) => setTimeout(r, 100));
    expect((await open(token)).res.status).toBe(200);
  });

  it('stops sending role events once the role is gone', async () => {
    const stream = await open(tokenOf('acme', 'ada', 'admin'));
    await t.feed.publishToRoles(ACME, ['admin'], note('as admin'));
    await eventually(() => stream.messages().length === 1);

    t.verify.mockResolvedValue({
      userId: 'ada',
      email: 'ada@example.test',
      roles: ['member'],
      tenantId: ACME,
      jti: 'j',
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    await t.connections.revalidate();
    await t.feed.publishToRoles(ACME, ['admin'], note('not any more'));
    await t.feed.publishToTenant(ACME, note('everyone'));

    await eventually(() => stream.messages().length === 2);
    expect(stream.messages()).toEqual(['as admin', 'everyone']);
  });

  it('ends open streams on shutdown', async () => {
    const stream = await open(tokenOf('acme', 'ada'));
    t.connections.closeAll();
    await eventually(() => stream.ended());
  });
});
