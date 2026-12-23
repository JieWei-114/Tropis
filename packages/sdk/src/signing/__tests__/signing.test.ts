import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { buildCanonicalString, signRequest, createSignedFetch } from '../index';

/**
 * The request-signing test vector every implementation's tests read
 * (testdata/signing/vector.json): one copy, so the SDK signer, the backend
 * guard and the Rust service cannot drift apart.
 */
const VECTOR = JSON.parse(
  readFileSync(
    new URL('../../../../../testdata/signing/vector.json', import.meta.url),
    'utf8',
  ),
) as {
  method: string;
  path: string;
  timestamp: number;
  nonce: string;
  body: string;
  keyId: string;
  secret: string;
  bodySha256: string;
  expectedSignature: string;
};

describe('signRequest', () => {
  it('builds the canonical string per docs/api-conventions.md', async () => {
    const canonical = await buildCanonicalString(
      VECTOR.method,
      VECTOR.path,
      String(VECTOR.timestamp),
      VECTOR.nonce,
      VECTOR.body,
    );
    expect(canonical).toBe(
      `POST\n${VECTOR.path}\n${VECTOR.timestamp}\n${VECTOR.nonce}\n${VECTOR.bodySha256}`,
    );
  });

  it('matches the backend signature for the shared test vector', async () => {
    const headers = await signRequest({
      method: VECTOR.method,
      path: VECTOR.path,
      body: VECTOR.body,
      keyId: VECTOR.keyId,
      secret: VECTOR.secret,
      timestamp: VECTOR.timestamp,
      nonce: VECTOR.nonce,
    });
    expect(headers).toEqual({
      'X-Api-Key': VECTOR.keyId,
      'X-Timestamp': String(VECTOR.timestamp),
      'X-Nonce': VECTOR.nonce,
      'X-Signature': VECTOR.expectedSignature,
    });
  });

  it('defaults timestamp to now and nonce to a uuid', async () => {
    const headers = await signRequest({
      method: 'GET',
      path: '/api/v1/thing',
      keyId: 'k',
      secret: 's',
    });
    expect(Number(headers['X-Timestamp'])).toBeCloseTo(
      Math.floor(Date.now() / 1000),
      -1,
    );
    expect(headers['X-Nonce']).toMatch(/^[0-9a-f-]{36}$/);
    expect(headers['X-Signature']).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('createSignedFetch', () => {
  it('adds the four signing headers to the outgoing request', async () => {
    let captured: RequestInit | undefined;
    const fetchImpl = (async (_input: unknown, init?: RequestInit) => {
      captured = init;
      return new Response('{}');
    }) as typeof fetch;

    const signedFetch = createSignedFetch({
      keyId: VECTOR.keyId,
      secret: VECTOR.secret,
      fetchImpl,
    });
    await signedFetch(`http://localhost:3100${VECTOR.path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: VECTOR.body,
    });

    const headers = new Headers(captured?.headers);
    expect(headers.get('X-Api-Key')).toBe(VECTOR.keyId);
    expect(headers.get('X-Signature')).toMatch(/^[0-9a-f]{64}$/);
    expect(headers.get('Content-Type')).toBe('application/json');
  });

  it('sends a traceparent: the active one, or a fresh trace', async () => {
    const seen: Headers[] = [];
    const fetchImpl = (async (_input: unknown, init?: RequestInit) => {
      seen.push(new Headers(init?.headers));
      return new Response('{}');
    }) as typeof fetch;
    const active = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';

    await createSignedFetch({ keyId: 'k', secret: 's', fetchImpl })(
      'http://x/api/y',
    );
    await createSignedFetch({
      keyId: 'k',
      secret: 's',
      fetchImpl,
      traceparent: () => active,
    })('http://x/api/y');

    expect(seen[0]!.get('traceparent')).toMatch(
      /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/,
    );
    expect(seen[1]!.get('traceparent')).toBe(active);
  });

  it('rejects non-string bodies (signature must cover exact bytes)', async () => {
    const signedFetch = createSignedFetch({ keyId: 'k', secret: 's' });
    await expect(
      signedFetch('http://x/api/y', {
        method: 'POST',
        body: new Blob(['x']),
      }),
    ).rejects.toThrow(/must be a string/);
  });
});
