import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { CapabilityUnavailableError } from '../../capability';
import { TurnstileHumanCheckAdapter } from '../adapters/turnstile/turnstile-human-check.adapter';

describe('TurnstileHumanCheckAdapter', () => {
  let server: Server;
  let url: string;
  let answer: { status?: number; body?: unknown; hang?: boolean };
  let asked: unknown[];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString()));
      req.on('end', () => {
        asked.push(JSON.parse(body));
        if (answer.hang) return;
        res.writeHead(answer.status ?? 200, {
          'content-type': 'application/json',
        });
        res.end(JSON.stringify(answer.body));
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });
  beforeEach(() => (asked = []));

  const verify = (token = 'solved') =>
    new TurnstileHumanCheckAdapter('secret', url, 200).verify({
      token,
      action: 'sign_up',
      clientIp: '203.0.113.9',
    });

  it('accepts a token solved for this action, sent with the secret and address', async () => {
    answer = { body: { success: true, action: 'sign_up' } };

    await expect(verify()).resolves.toBe(true);

    expect(asked).toEqual([
      { secret: 'secret', response: 'solved', remoteip: '203.0.113.9' },
    ]);
  });

  it.each([
    ['solved for another form', { success: true, action: 'contact' }],
    [
      'used before',
      { success: false, 'error-codes': ['timeout-or-duplicate'] },
    ],
  ])('refuses a token %s', async (_why, body) => {
    answer = { body };
    await expect(verify()).resolves.toBe(false);
  });

  it('refuses a missing token without asking', async () => {
    await expect(verify('')).resolves.toBe(false);
    expect(asked).toEqual([]);
  });

  it.each([
    [
      'our secret is refused',
      { body: { success: false, 'error-codes': ['invalid-input-secret'] } },
    ],
    ['it does not answer in time', { hang: true }],
  ])('does not blame the visitor when %s', async (_why, given) => {
    answer = given;
    await expect(verify()).rejects.toBeInstanceOf(CapabilityUnavailableError);
  });
});
