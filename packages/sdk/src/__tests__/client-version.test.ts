import { afterEach, describe, expect, it, vi } from 'vitest';
import { ERROR_CATALOG } from '@tropis/contracts-errors';
import { createApi } from '../api';
import { createEventStream } from '../realtime/index';

const REFUSAL = ERROR_CATALOG.CLIENT_TOO_OLD;
const problem = () =>
  Response.json(
    {
      type: 'https://errors.tropis.dev/client-too-old',
      title: REFUSAL.publicMessage,
      status: REFUSAL.httpStatus,
      code: 'CLIENT_TOO_OLD',
    },
    { status: REFUSAL.httpStatus },
  );
/** The ErrorInfo the backend puts on a refused call, as Connect sends it. */
const rpcError = () => {
  // google.rpc.ErrorInfo { reason: "CLIENT_TOO_OLD", domain: "tropis" }
  const field = (n: number, text: string) =>
    String.fromCharCode((n << 3) | 2, text.length) + text;
  const value = btoa(field(1, 'CLIENT_TOO_OLD') + field(2, 'tropis'));
  return Response.json(
    {
      code: 'failed_precondition',
      message: REFUSAL.publicMessage,
      details: [{ type: 'google.rpc.ErrorInfo', value }],
    },
    { status: 400 },
  );
};

function setup(answer: () => Response) {
  const sent: Request[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo, init?: RequestInit) => {
    sent.push(new Request(input, init));
    return answer();
  });
  const onTooOld = vi.fn();
  const client = { version: 'ios@1.0.0', onTooOld };
  const store = {
    get: vi.fn(async () => 'refresh-1'),
    set: vi.fn(async () => undefined),
    clear: vi.fn(async () => undefined),
  };
  const api = createApi({
    rpcBaseUrl: 'http://rpc.test',
    restBaseUrl: 'http://api.test',
    secureTokenStore: store,
    client,
  });
  return { api, client, onTooOld, sent, store };
}

afterEach(() => vi.unstubAllGlobals());

describe('an app the server no longer works with', () => {
  it('is told so on an RPC, which says which app is calling', async () => {
    const { api, onTooOld, sent } = setup(rpcError);
    await expect(api.fetchMe()).rejects.toThrow();
    expect(sent[0].headers.get('x-tropis-client-version')).toBe('ios@1.0.0');
    expect(onTooOld).toHaveBeenCalledTimes(1);
  });

  // A refusal that ended the session would sign everybody out who updates.
  it('keeps its session when the refresh is refused', async () => {
    const { api, onTooOld, store } = setup(problem);
    await expect(api.restoreSession()).rejects.toThrow();
    expect(onTooOld).toHaveBeenCalled();
    expect(store.clear).not.toHaveBeenCalled();
  });

  it('is told so by the event stream', async () => {
    const { api, client, onTooOld } = setup(problem);
    api.session.setToken('header.e30.signature');
    const stop = createEventStream({
      baseUrl: 'http://api.test',
      session: api.session,
      client,
    }).subscribe(() => undefined);
    await vi.waitFor(() => expect(onTooOld).toHaveBeenCalled());
    stop();
  });

  it('is not bothered by any other failure', async () => {
    const { api, onTooOld } = setup(() => new Response(null, { status: 500 }));
    await expect(api.login('a@example.com', 'x')).rejects.toThrow();
    expect(onTooOld).not.toHaveBeenCalled();
  });
});
