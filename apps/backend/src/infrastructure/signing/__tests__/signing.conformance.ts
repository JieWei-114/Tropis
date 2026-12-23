import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ConformanceTarget } from '../../capability/__tests__/conformance-helpers';
import type { SignatureInput, SigningPort } from '../signing.port';

/**
 * The request-signing test vector every implementation's tests read
 * (testdata/signing/vector.json): one copy, so the guard, the SDK signer,
 * the adapters and the Rust service cannot drift apart.
 */
const SHARED = JSON.parse(
  readFileSync(
    join(__dirname, '../../../../../../testdata/signing/vector.json'),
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
  expectedSignature: string;
};
/** The vector with its timestamp as the header string adapters receive. */
export const SIGNING_VECTOR = {
  ...SHARED,
  timestamp: String(SHARED.timestamp),
};

const vectorInput = (
  overrides: Partial<SignatureInput> = {},
): SignatureInput => ({
  method: SIGNING_VECTOR.method,
  path: SIGNING_VECTOR.path,
  timestamp: SIGNING_VECTOR.timestamp,
  nonce: SIGNING_VECTOR.nonce,
  body: Buffer.from(SIGNING_VECTOR.body),
  keyId: SIGNING_VECTOR.keyId,
  ...overrides,
});

/** A request inside the ±300 s window, for adapters that check freshness. */
const freshInput = (overrides: Partial<SignatureInput> = {}) =>
  vectorInput({
    timestamp: String(Math.floor(Date.now() / 1000)),
    ...overrides,
  });

/**
 * Behaviour every SigningPort adapter must share. The adapter under test must
 * know SIGNING_VECTOR.keyId → SIGNING_VECTOR.secret (native: via API_KEYS).
 */
export function describeSigningPort(
  name: string,
  target: ConformanceTarget<SigningPort>,
): void {
  describe(`SigningPort conformance: ${name}`, () => {
    let port: SigningPort;
    const secret = SIGNING_VECTOR.secret;

    beforeAll(async () => {
      port = await target.make();
    });

    afterAll(async () => {
      await target.teardown?.(port);
    });

    it('signs the shared test vector to the pinned signature', async () => {
      await expect(port.sign(vectorInput(), secret)).resolves.toBe(
        SIGNING_VECTOR.expectedSignature,
      );
    });

    it('accepts the signature it produced', async () => {
      const input = freshInput();
      const signature = await port.sign(input, secret);
      await expect(port.verify(input, signature, secret)).resolves.toBe(true);
    });

    it('rejects a signature over a different body', async () => {
      const signature = await port.sign(freshInput(), secret);
      await expect(
        port.verify(freshInput({ body: Buffer.from('{}') }), signature, secret),
      ).resolves.toBe(false);
    });

    it('rejects a signature over a different path or method', async () => {
      const signature = await port.sign(freshInput(), secret);
      await expect(
        port.verify(freshInput({ path: '/api/v1/other' }), signature, secret),
      ).resolves.toBe(false);
      await expect(
        port.verify(freshInput({ method: 'PUT' }), signature, secret),
      ).resolves.toBe(false);
    });

    it('rejects a malformed signature', async () => {
      await expect(port.verify(freshInput(), 'not-hex', secret)).resolves.toBe(
        false,
      );
      await expect(
        port.verify(freshInput(), 'f'.repeat(64), secret),
      ).resolves.toBe(false);
    });

    it('reports up', async () => {
      await expect(port.health()).resolves.toMatchObject({ status: 'up' });
    });
  });
}
