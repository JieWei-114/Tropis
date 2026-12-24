// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answerPoll } from '../server/answer';

const form = (choice?: string) => {
  const data = new FormData();
  if (choice) data.set('choice', choice);
  return data;
};
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock.mockReset());
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.stubEnv('BACKEND_URL', 'http://backend');
  vi.stubEnv('TRACK_API_KEY_ID', 'key');
  vi.stubEnv('TRACK_API_SECRET', 'secret');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('answerPoll', () => {
  it('sends a signed event with the choice and nothing about the person', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 202 }));

    expect(await answerPoll('open', form('alerts'))).toBe('done');

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://backend/api/v1/track/secure');
    const headers = new Headers(init?.headers);
    expect(headers.get('x-api-key')).toBe('key');
    expect(headers.get('x-signature')).toMatch(/^[0-9a-f]{64}$/);
    const [event] = JSON.parse(String(init?.body)).events;
    expect(event).toMatchObject({
      eventName: 'poll.answer',
      props: { poll: 'next', choice: 'alerts' },
    });
    expect(Object.keys(event).sort()).toEqual([
      'anonymousId',
      'eventId',
      'eventName',
      'page',
      'props',
      'sessionId',
      'timestamp',
    ]);
  });

  // Anyone can post to a Server Action, with any text.
  it.each([undefined, 'something else'])('sends nothing for %s', async (c) => {
    expect(await answerPoll('open', form(c))).toBe('choose');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says so when it is closed, refused or the backend is away', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 429 }));
    expect(await answerPoll('open', form('alerts'))).toBe('failed');
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    expect(await answerPoll('open', form('alerts'))).toBe('failed');
    vi.stubEnv('TRACK_API_SECRET', '');
    expect(await answerPoll('open', form('alerts'))).toBe('closed');
  });
});
