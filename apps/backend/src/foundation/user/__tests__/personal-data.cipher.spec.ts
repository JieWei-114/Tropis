import { LocalDataKeys } from '../../../infrastructure/crypto/adapters/local/local-data-keys.adapter';
import { toTenantId, type TenantId } from '../../../kernel/keyspace';
import { PersonalDataCipher } from '../repositories/personal-data.cipher';

const ACME = toTenantId('acme');
const GLOBEX = toTenantId('globex');
const [OLD, NEW] = ['A', 'B'].map((c) => `${c.repeat(42)}A`);
const ADA = { name: 'Ada', email: 'Ada@Example.com', age: 36 };

/** The stored lookup keys, as the collection keeps them. */
function lookupKeys() {
  const rows = new Map<string, string>();
  return {
    rows,
    wrappedKey: jest.fn((tenant: TenantId) =>
      Promise.resolve(rows.get(tenant) ?? null),
    ),
    keep: (tenant: TenantId, wrapped: string) => {
      if (!rows.has(tenant)) rows.set(tenant, wrapped);
      return Promise.resolve(rows.get(tenant)!);
    },
    rewrap: (tenant: TenantId, _from: string, to: string) =>
      Promise.resolve(void rows.set(tenant, to)),
  };
}

/** A process with these master keys; `keys` is the database it shares. */
function processWith(
  keys: ReturnType<typeof lookupKeys>,
  current: string,
  previous?: string,
) {
  const master = new LocalDataKeys(current, previous);
  const open = jest.spyOn(master, 'open');
  return { open, cipher: new PersonalDataCipher(master, keys as never) };
}
const never = () => Promise.reject(new Error('not rotated'));

describe('PersonalDataCipher', () => {
  it('keeps nothing readable, and reads it back', async () => {
    const { cipher } = processWith(lookupKeys(), NEW);

    const sealed = await cipher.seal(ACME, 'u1', ADA);

    // The shape, not "does not contain 36": random text contains it at times.
    expect(Object.keys(sealed).sort()).toEqual(['age', 'email', 'key', 'name']);
    for (const value of Object.values(sealed)) {
      expect(value).toMatch(/^v1\.[\w-]{38,}$/); // at least a nonce and a tag
    }
    await expect(cipher.open(ACME, 'u1', sealed, never)).resolves.toEqual({
      ...ADA,
      email: 'ada@example.com',
    });
  });

  it('seals one changed field with the key the person has', async () => {
    const { cipher } = processWith(lookupKeys(), NEW);
    const sealed = await cipher.seal(ACME, 'u1', ADA);

    const change = await cipher.seal(ACME, 'u1', { name: 'A.' }, sealed.key);

    expect(Object.keys(change).sort()).toEqual(['key', 'name']);
    await expect(
      cipher.open(ACME, 'u1', { ...sealed, ...change }, never),
    ).resolves.toMatchObject({ name: 'A.', email: 'ada@example.com' });
  });

  // A record copied over another one must not read as that person.
  it.each([
    ['another person', ACME, 'u2'],
    ['another tenant', GLOBEX, 'u1'],
  ])('does not open for %s', async (_who, tenant, user) => {
    const keys = lookupKeys();
    const sealed = await processWith(keys, NEW).cipher.seal(ACME, 'u1', ADA);

    await expect(
      processWith(keys, NEW).cipher.open(tenant, user, sealed, never),
    ).rejects.toMatchObject({ code: 'INTERNAL' });
  });

  it('finds an address whatever its case, and matches none across tenants', async () => {
    const { cipher } = processWith(lookupKeys(), NEW);

    const tag = await cipher.emailTag(ACME, 'Ada@Example.com');

    expect(await cipher.emailTag(ACME, 'ada@example.com')).toBe(tag);
    expect(await cipher.emailTag(GLOBEX, 'ada@example.com')).not.toBe(tag);
  });

  it('wraps the keys again after a rotation, and needs the old one no more', async () => {
    const keys = lookupKeys();
    const before = processWith(keys, OLD).cipher;
    const sealed = await before.seal(ACME, 'u1', ADA);
    const tag = await before.emailTag(ACME, ADA.email);
    const rewrap = jest.fn((_to: string) => Promise.resolve());

    const during = processWith(keys, NEW, OLD).cipher;
    await during.open(ACME, 'u1', sealed, rewrap);
    await during.emailTag(ACME, ADA.email);

    const after = processWith(keys, NEW).cipher;
    const key = rewrap.mock.calls[0][0];
    await expect(
      after.open(ACME, 'u1', { ...sealed, key }, never),
    ).resolves.toMatchObject({ name: 'Ada' });
    await expect(after.emailTag(ACME, ADA.email)).resolves.toBe(tag);
  });

  it('unwraps a key once for many reads, but asks again after a failure', async () => {
    const keys = lookupKeys();
    const sealed = await processWith(keys, NEW).cipher.seal(ACME, 'u1', ADA);
    const { cipher, open } = processWith(keys, NEW);
    open.mockRejectedValueOnce(new Error('the key service is away'));
    const read = () => cipher.open(ACME, 'u1', sealed, never);

    await expect(read()).rejects.toThrow('away');
    await read();
    await read();

    expect(open).toHaveBeenCalledTimes(2);
  });
});
