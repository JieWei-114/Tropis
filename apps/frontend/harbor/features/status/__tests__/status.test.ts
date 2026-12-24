// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkApi, checkRpc } from '../server/checks';
import { liveResponse } from '../server/live';

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  vi.stubGlobal('fetch', fetchMock.mockReset());
  fetchMock.mockImplementation(async () => new Response('{}'));
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.stubEnv('BACKEND_URL', 'http://backend');
  vi.stubEnv('BACKEND_RPC_URL', 'http://rpc');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('checks', () => {
  it('says down for a refusal, a failure and a server that is stopping', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect((await checkApi()).state).toBe('down');
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    expect((await checkApi()).state).toBe('down');
    fetchMock.mockResolvedValueOnce(Response.json({ status: 'NOT_SERVING' }));
    expect((await checkRpc()).state).toBe('down');
    fetchMock.mockResolvedValueOnce(Response.json({ status: 'SERVING' }));
    expect((await checkRpc()).state).toBe('up');
  });

  it('asks nobody when the site runs by itself', async () => {
    vi.stubEnv('BACKEND_URL', '');
    expect((await checkApi()).state).toBe('absent');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('live answer times', () => {
  const watch = (lastSeen?: string) => {
    const left = new AbortController();
    const response = liveResponse(
      new Request('http://site/api/live', {
        signal: left.signal,
        headers: lastSeen ? { 'last-event-id': lastSeen } : {},
      }),
    );
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    /** The id of the next measurement. */
    const next = async (): Promise<string> => {
      const text = decoder.decode((await reader.read()).value);
      return /^id: (\d+)/.exec(text)?.[1] ?? next();
    };
    return { response, reader, next, leave: () => left.abort() };
  };
  const tick = () => vi.advanceTimersByTimeAsync(5_000);

  it('asks the backend once for everybody, and stops with the last viewer', async () => {
    const [a, b] = [watch(), watch()];
    expect(await a.next()).toBe(await b.next());
    await tick();
    expect(await a.next()).toBe(await b.next());
    expect(fetchMock).toHaveBeenCalledTimes(2);

    a.leave();
    b.leave();
    await tick();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('sends a returning browser what it missed and no more', async () => {
    const stays = watch();
    const first = await stays.next();
    await tick();
    const second = await stays.next();

    const back = watch(first);
    expect(await back.next()).toBe(second);
    stays.leave();
    back.leave();
  });

  it('ends the streams when the server stops, or it could not', async () => {
    const viewer = watch();
    await viewer.next();
    process.emit('SIGTERM');
    expect((await viewer.reader.read()).done).toBe(true);
  });
});
