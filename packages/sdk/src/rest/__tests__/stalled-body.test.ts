import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRefresher } from '../../auth/refresh';
import { createTokenStore } from '../../auth/token';
import { NetworkError } from '../../errors/index';
import { createRestClient } from '../index';

// Reproduces the gap: the timer stopped at the headers, so a body that stalled
// was waited for without end. A real server, since a made-up Response has
// nothing that can stall.
describe('an answer that stalls after its headers', () => {
  let server: Server;
  let baseUrl: string;
  const timeoutMs = 100;

  beforeAll(async () => {
    server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"accessToken":');
    });
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it('is a timeout for a REST call', async () => {
    const login = createRestClient({ baseUrl, timeoutMs }).login('a@b.co', 'x');
    await expect(login).rejects.toBeInstanceOf(NetworkError);
  });

  it('does not end the session, nor hold a refresh', async () => {
    const refresh = createRefresher(baseUrl, createTokenStore(), { timeoutMs });
    expect(await refresh.outcome()).toEqual({ status: 'unreachable' });
  });
});
