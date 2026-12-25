import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mutualTlsFor, verifiedTls } from '../tls';

describe('the certificate shown to a store', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mtls-'));
  beforeAll(() => {
    for (const name of ['ca.crt', 'tls.crt', 'tls.key'])
      writeFileSync(join(dir, name), name);
  });
  afterAll(() => rmSync(dir, { recursive: true }));

  const files = { ca: 'ca.crt', cert: 'tls.crt', key: 'tls.key' };

  it.each([
    'https://clickhouse:8443',
    'mongodb+srv://db.example.com/tropis',
    'mongodb://db:27017/tropis?replicaSet=rs0&tls=true',
  ])('goes to %s', (address) => {
    expect(mutualTlsFor(address, dir)).toMatchObject(files);
  });

  // Certificates given to a client that speaks cleartext would switch TLS on.
  it('does not go to a store without TLS', () => {
    expect(mutualTlsFor('mongodb://db:27017/tropis', dir)).toBeUndefined();
    expect(mutualTlsFor('http://clickhouse:8123', dir)).toBeUndefined();
  });

  it("goes along with a store's own CA", () => {
    expect(verifiedTls('its\\nown', dir)).toMatchObject({
      ...files,
      ca: 'its\nown',
    });
  });
});
