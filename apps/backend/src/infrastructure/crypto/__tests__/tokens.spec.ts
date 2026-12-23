import { createHmac, randomBytes } from 'crypto';
import { SignJWT } from 'jose';
import {
  LocalTokenKeys,
  LocalTokenSigner,
  verificationKeys,
} from '../adapters/local/local-tokens.adapter';
import {
  privateKeyFrom,
  publicKeyOf,
  publicTokenKey,
} from '../adapters/local/ed25519-keys';
import { LocalKeyedHmac } from '../adapters/local/local-keyed-hmac.adapter';

const seed = () => randomBytes(32).toString('base64url');
const publicOf = (s: string) => publicKeyOf(privateKeyFrom(s));

describe('access tokens (EdDSA)', () => {
  const key = seed();
  const signer = new LocalTokenSigner(key);
  const CLAIMS = {
    sub: 'u1',
    email: 'a@example.com',
    tenantId: 'acme',
    jti: 't1',
    tv: 3,
  };
  const keys = new LocalTokenKeys(verificationKeys(key, ''));

  it('derives the public key and thumbprint of the RFC 8037 example key', () => {
    const x = publicOf('nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A');
    expect(x).toBe('11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo');
    expect(publicTokenKey(x).kid).toBe(
      'kPrK_qmxVWaYVA9wwBF6Iuo3vVzz7TxHCTwXBygrS4k',
    );
  });

  it('verifies what it signed, with public keys only', async () => {
    const token = await signer.sign(CLAIMS, 900);
    const verifier = new LocalTokenKeys(verificationKeys('', publicOf(key)));
    await expect(verifier.verify(token)).resolves.toMatchObject(CLAIMS);
  });

  it('publishes public halves only', async () => {
    const { keys: published } = await keys.jwks();
    expect(published).toEqual([publicTokenKey(publicOf(key))]);
    expect(JSON.stringify(published)).not.toContain(key);
  });

  // A rotation: verifiers list the next key before anything is signed with
  // it, and keep the old one until its last token has expired.
  it('accepts tokens of every listed key, and of no other', async () => {
    const next = seed();
    const both = new LocalTokenKeys([publicOf(key), publicOf(next)]);
    const old = await signer.sign(CLAIMS, 900);
    const fresh = await new LocalTokenSigner(next).sign(CLAIMS, 900);
    await expect(both.verify(old)).resolves.toBeDefined();
    await expect(both.verify(fresh)).resolves.toBeDefined();
    await expect(keys.verify(fresh)).rejects.toThrow('unknown key');
  });

  it('refuses an expired, altered, unsigned or differently typed token', async () => {
    const good = await signer.sign(CLAIMS, 900);
    const [h, , s] = good.split('.');
    const b64 = (v: object) =>
      Buffer.from(JSON.stringify(v)).toString('base64url');
    const { kid, x } = publicTokenKey(publicOf(key));
    const claims = {
      sub: 'admin',
      iss: 'tropis',
      exp: Math.floor(Date.now() / 1000) + 60,
    };
    // The classic confusion: HS256 with the public key as the secret.
    const hs = `${b64({ alg: 'HS256', typ: 'at+jwt', kid })}.${b64(claims)}`;
    const forged = {
      expired: await signer.sign(CLAIMS, -1),
      altered: `${h}.${b64(claims)}.${s}`,
      unsigned: `${b64({ alg: 'none', typ: 'at+jwt', kid })}.${b64(claims)}.`,
      hmac: `${hs}.${createHmac('sha256', Buffer.from(x, 'base64url')).update(hs).digest('base64url')}`,
      otherType: await new SignJWT(claims)
        .setProtectedHeader({ alg: 'EdDSA', typ: 'JWT', kid })
        .sign(privateKeyFrom(key)),
    };
    for (const [name, token] of Object.entries(forged)) {
      const outcome = await keys.verify(token).then(
        () => 'accepted',
        () => 'refused',
      );
      expect([name, outcome]).toEqual([name, 'refused']);
    }
  });

  it('does not start without a key, or with a malformed one', () => {
    expect(() => new LocalTokenKeys([])).toThrow('JWT_PUBLIC_KEYS');
    expect(() => new LocalTokenKeys(['short'])).toThrow('32 bytes');
    expect(() => new LocalTokenSigner('short')).toThrow('32 bytes');
  });
});

describe('keyed HMAC', () => {
  const hmac = new LocalKeyedHmac('master-key-1');

  it('accepts its own tag, for its own purpose and data only', async () => {
    const tag = await hmac.tag('refresh-token', 'data');
    await expect(hmac.verify('refresh-token', 'data', tag)).resolves.toBe(true);
    await expect(hmac.verify('refresh-token', 'date', tag)).resolves.toBe(
      false,
    );
    await expect(hmac.verify('oauth-state', 'data', tag)).resolves.toBe(false);
    await expect(hmac.verify('refresh-token', 'data', '')).resolves.toBe(false);
  });

  it('accepts the previous key after a rotation, and tags with the new one', async () => {
    const old = await hmac.tag('refresh-token', 'data');
    const rotated = new LocalKeyedHmac('master-key-2', 'master-key-1');
    await expect(rotated.verify('refresh-token', 'data', old)).resolves.toBe(
      true,
    );
    await expect(
      hmac.verify(
        'refresh-token',
        'data',
        await rotated.tag('refresh-token', 'data'),
      ),
    ).resolves.toBe(false);
  });
});
