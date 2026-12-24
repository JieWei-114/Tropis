import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'crypto';
import { isAppError } from '../../../kernel/errors';
import { toTenantId } from '../../../kernel/keyspace';
import type { DataKeyOwner, DataKeysPort } from '../data-keys.port';
import type { KeyedHmacPort } from '../keyed-hmac.port';
import type {
  RequestSignaturesPort,
  SignedRequest,
} from '../request-signatures.port';
import { buildCanonicalString, computeSignature } from '../signature.canonical';
import type { TokenSignerPort } from '../token.port';
import { LocalDataKeys } from '../adapters/local/local-data-keys.adapter';
import { LocalKeyedHmac } from '../adapters/local/local-keyed-hmac.adapter';
import { LocalRequestSignatures } from '../adapters/local/local-request-signatures.adapter';
import {
  LocalTokenKeys,
  LocalTokenSigner,
  verificationKeys,
} from '../adapters/local/local-tokens.adapter';

/**
 * The request-signing test vector every implementation's tests read
 * (testdata/signing/vector.json): one copy, so the guard, the SDK signer,
 * the adapters and the Rust service cannot drift apart.
 */
const VECTOR = JSON.parse(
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
};

/** The keys the implementation under test must be started with. */
export const CONFORMANCE_KEYS = {
  JWT_PRIVATE_KEY: 'nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A', // RFC 8037
  AUTH_HMAC_KEY: 'conformance-hmac-key-of-32-characters',
  AUTH_HMAC_KEY_PREVIOUS: 'conformance-previous-hmac-key-32-chars',
  API_KEY_SEAL_KEY: 'AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI',
  API_KEY_SEAL_KEY_PREVIOUS: 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE',
  USER_DATA_KEY: 'AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM',
};

export interface KeyHolder {
  tokens: TokenSignerPort;
  hmac: KeyedHmacPort;
  signatures: RequestSignaturesPort;
  dataKeys: DataKeysPort;
  userDataKeys: DataKeysPort;
}

export function localKeyHolder(): KeyHolder {
  return {
    tokens: new LocalTokenSigner(CONFORMANCE_KEYS.JWT_PRIVATE_KEY),
    hmac: new LocalKeyedHmac(
      CONFORMANCE_KEYS.AUTH_HMAC_KEY,
      CONFORMANCE_KEYS.AUTH_HMAC_KEY_PREVIOUS,
    ),
    signatures: new LocalRequestSignatures(
      CONFORMANCE_KEYS.API_KEY_SEAL_KEY,
      CONFORMANCE_KEYS.API_KEY_SEAL_KEY_PREVIOUS,
    ),
    dataKeys: new LocalDataKeys(
      CONFORMANCE_KEYS.API_KEY_SEAL_KEY,
      CONFORMANCE_KEYS.API_KEY_SEAL_KEY_PREVIOUS,
    ),
    userDataKeys: new LocalDataKeys(CONFORMANCE_KEYS.USER_DATA_KEY),
  };
}

const request = (overrides: Partial<SignedRequest> = {}): SignedRequest => ({
  method: VECTOR.method,
  path: VECTOR.path,
  // Now: an implementation may check the ±300 s window itself.
  timestamp: String(Math.floor(Date.now() / 1000)),
  nonce: VECTOR.nonce,
  body: Buffer.from(VECTOR.body),
  keyId: VECTOR.keyId,
  ...overrides,
});

const TENANT = toTenantId('acme');

/** What the partner holding `secret` sends. */
const signatureOf = (r: SignedRequest, secret: string) =>
  computeSignature(
    secret,
    buildCanonicalString(r.method, r.path, r.timestamp, r.nonce, r.body),
  );

/**
 * What every holder of the keys must do alike, compared with the local
 * adapter: an environment can then move between KEYS_ADAPTER=local and
 * native without signing anyone out.
 */
export function describeKeyHolder(name: string, make: () => KeyHolder): void {
  describe(`Keys conformance: ${name}`, () => {
    const local = localKeyHolder();
    let keys: KeyHolder;
    beforeAll(() => {
      keys = make();
    });

    it('signs access tokens the backend verifies with the public key', async () => {
      const verifier = new LocalTokenKeys(
        verificationKeys(CONFORMANCE_KEYS.JWT_PRIVATE_KEY, ''),
      );
      const claims = {
        sub: 'u1',
        email: 'zoë@example.com',
        tenantId: 'acme',
        jti: randomUUID(),
        tv: 3,
      };
      const got = await verifier.verify(await keys.tokens.sign(claims, 900));
      const { iat, exp, ...rest } = got as { iat: number; exp: number };
      expect(rest).toEqual({ ...claims, iss: 'tropis' });
      expect(exp - iat).toBe(900);
      expect(Math.abs(iat - Date.now() / 1000)).toBeLessThan(5);
    });

    it.each(['refresh-token', 'oauth-state'] as const)(
      'makes the same %s tags as the local adapter',
      async (purpose) => {
        const tag = await keys.hmac.tag(purpose, 'dätä');
        expect(tag).toBe(await local.hmac.tag(purpose, 'dätä'));
        await expect(keys.hmac.verify(purpose, 'dätä', tag)).resolves.toBe(
          true,
        );
        await expect(keys.hmac.verify(purpose, 'data', tag)).resolves.toBe(
          false,
        );
      },
    );

    it('accepts tags of the previous key, and none of another purpose', async () => {
      const old = await new LocalKeyedHmac(
        CONFORMANCE_KEYS.AUTH_HMAC_KEY_PREVIOUS,
      ).tag('refresh-token', 'data');
      await expect(
        keys.hmac.verify('refresh-token', 'data', old),
      ).resolves.toBe(true);
      await expect(keys.hmac.verify('oauth-state', 'data', old)).resolves.toBe(
        false,
      );
    });

    const codeOf = (p: Promise<unknown>) =>
      p.then(
        () => 'accepted',
        (err: unknown) => (isAppError(err) ? err.code : String(err)),
      );

    it('accepts a request signed with a secret either adapter issued', async () => {
      const r = request();
      for (const [issuer, checker] of [
        [keys, keys],
        [keys, local],
        [local, keys],
      ]) {
        const { secret, sealedSecret } = await issuer.signatures.issueSecret(
          TENANT,
          r.keyId,
        );
        expect(sealedSecret).not.toContain(secret);
        const key = { tenantId: TENANT, sealedSecret };
        await expect(
          checker.signatures.verify(r, signatureOf(r, secret), key),
        ).resolves.toBeUndefined();
      }
    });

    it('opens what the previous seal key sealed', async () => {
      const r = request();
      const { secret, sealedSecret } = await new LocalRequestSignatures(
        CONFORMANCE_KEYS.API_KEY_SEAL_KEY_PREVIOUS,
      ).issueSecret(TENANT, r.keyId);
      const key = { tenantId: TENANT, sealedSecret };
      await expect(
        keys.signatures.verify(r, signatureOf(r, secret), key),
      ).resolves.toBeUndefined();
    });

    it('refuses an altered request and a malformed signature', async () => {
      const r = request();
      const { secret, sealedSecret } = await keys.signatures.issueSecret(
        TENANT,
        r.keyId,
      );
      const signature = signatureOf(r, secret);
      const key = { tenantId: TENANT, sealedSecret };
      const refusals = await Promise.all(
        (
          [
            [{ ...r, body: Buffer.from('{}') }, signature],
            [{ ...r, path: '/api/v1/other' }, signature],
            [{ ...r, method: 'PUT' }, signature],
            [{ ...r, nonce: 'other' }, signature],
            [r, 'not-hex'],
            [r, 'f'.repeat(64)],
          ] as [SignedRequest, string][]
        ).map(([req, sig]) => codeOf(keys.signatures.verify(req, sig, key))),
      );
      expect(refusals).toEqual(Array<string>(6).fill('SIGNATURE_INVALID'));
    });

    // Writing to the registry must not be enough to act for a tenant.
    it('refuses a sealed secret moved to another tenant or key, or altered', async () => {
      const r = request();
      const { secret, sealedSecret } = await keys.signatures.issueSecret(
        TENANT,
        r.keyId,
      );
      const other = { ...r, keyId: 'ak_other' };
      const key = { tenantId: TENANT, sealedSecret };
      const verify = (
        ...args: Parameters<RequestSignaturesPort['verify']>
      ): Promise<void> => keys.signatures.verify(...args);
      const refusals = await Promise.all([
        codeOf(
          verify(r, signatureOf(r, secret), {
            ...key,
            tenantId: toTenantId('globex'),
          }),
        ),
        codeOf(verify(other, signatureOf(other, secret), key)),
        codeOf(
          verify(r, signatureOf(r, secret), {
            ...key,
            sealedSecret: `${sealedSecret.slice(0, 20)}AAAA${sealedSecret.slice(24)}`,
          }),
        ),
        codeOf(verify(r, 'x', { ...key, sealedSecret: '' })),
      ]);
      expect(refusals).toEqual(Array<string>(4).fill('API_KEY_UNKNOWN'));
    });

    const OWNER: DataKeyOwner = { tenantId: TENANT, subject: 'points/u1' };

    it('opens a data key either adapter wrapped, for its owner only', async () => {
      for (const [maker, opener] of [
        [keys, keys],
        [keys, local],
        [local, keys],
      ]) {
        const { cipher, wrapped } = await maker.dataKeys.create(OWNER);
        const sealed = cipher.seal('note/1', 'schön');
        const opened = await opener.dataKeys.open(OWNER, wrapped);
        expect(opened!.rewrapped).toBeUndefined();
        expect(opened!.cipher.open('note/1', sealed)).toBe('schön');
        // Moved to another entry, or read with another person's key.
        expect(opened!.cipher.open('note/2', sealed)).toBeNull();
        const other = await opener.dataKeys.create(OWNER);
        expect(other.cipher.open('note/1', sealed)).toBeNull();
        for (const wrong of [
          { ...OWNER, subject: 'points/u2' },
          { ...OWNER, tenantId: toTenantId('globex') },
        ]) {
          expect(await opener.dataKeys.open(wrong, wrapped)).toBeNull();
        }
      }
    });

    it('rewraps a data key the previous seal key had wrapped', async () => {
      const { cipher, wrapped } = await new LocalDataKeys(
        CONFORMANCE_KEYS.API_KEY_SEAL_KEY_PREVIOUS,
      ).create(OWNER);
      const { rewrapped } = (await keys.dataKeys.open(OWNER, wrapped))!;
      const after = await new LocalDataKeys(
        CONFORMANCE_KEYS.API_KEY_SEAL_KEY,
      ).open(OWNER, rewrapped!);
      expect(after!.cipher.open('n', cipher.seal('n', 'text'))).toBe('text');
    });

    // One key seals both: only the context tells them apart.
    // Every role that reads users may open these; nothing the admin role keeps.
    it('keeps the keys of user records apart from all others', async () => {
      const local = localKeyHolder();
      const user = await local.userDataKeys.create(OWNER);
      const other = await local.dataKeys.create(OWNER);

      const opened = await keys.userDataKeys.open(OWNER, user.wrapped);

      expect(opened!.cipher.tag('email', 'a@b.c')).toBe(
        user.cipher.tag('email', 'a@b.c'),
      );
      expect(await keys.userDataKeys.open(OWNER, other.wrapped)).toBeNull();
      expect(await keys.dataKeys.open(OWNER, user.wrapped)).toBeNull();
    });

    it('does not open a partner secret as a data key', async () => {
      const { sealedSecret } = await keys.signatures.issueSecret(TENANT, 'ak');
      await expect(
        keys.dataKeys.open({ tenantId: TENANT, subject: 'ak' }, sealedSecret),
      ).resolves.toBeNull();
    });

    it('reports up', async () => {
      await expect(keys.signatures.health()).resolves.toMatchObject({
        status: 'up',
      });
    });
  });
}
