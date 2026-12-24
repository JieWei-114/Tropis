import { randomUUID } from 'crypto';
import { Readable } from 'stream';
import { toTenantId } from '../../../kernel/keyspace';
import type { ConformanceTarget } from '../../capability/__tests__/conformance-helpers';
import type { ObjectsPort } from '../objects.port';

/** Behaviour every ObjectsPort adapter must share. */
export function describeObjectsPort(
  name: string,
  target: ConformanceTarget<ObjectsPort>,
): void {
  describe(`ObjectsPort conformance: ${name}`, () => {
    let port: ObjectsPort;
    const A = toTenantId('conf-a');
    const B = toTenantId('conf-b');

    beforeAll(async () => {
      port = await target.make();
    });

    afterAll(async () => {
      await target.teardown?.(port);
    });

    it('stores an object that its presigned URL serves back', async () => {
      const key = `conformance/${randomUUID()}.txt`;
      const body = Buffer.from('hello objects');
      await port.put(A, key, body, body.length, 'text/plain');

      const res = await fetch(await port.presignedGet(A, key, 60));
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('text/plain');
      expect(await res.text()).toBe('hello objects');
    });

    it('stores a stream', async () => {
      const key = `conformance/${randomUUID()}.txt`;
      const chunks = [Buffer.from('hello '), Buffer.from('stream')];
      await port.put(A, key, Readable.from(chunks), 12, 'text/plain');

      const res = await fetch(await port.presignedGet(A, key, 60));
      expect(await res.text()).toBe('hello stream');
    });

    it('serves a presigned GET with the requested Content-Disposition', async () => {
      const key = `conformance/${randomUUID()}.png`;
      const body = Buffer.from('not really a png');
      await port.put(A, key, body, body.length, 'image/png');

      const res = await fetch(
        await port.presignedGet(A, key, 60, {
          contentDisposition: 'attachment; filename="avatar.png"',
        }),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('content-disposition')).toBe(
        'attachment; filename="avatar.png"',
      );
    });

    it('deletes an object so its URL stops serving it', async () => {
      const key = `conformance/${randomUUID()}.txt`;
      const body = Buffer.from('bye');
      await port.put(A, key, body, body.length);
      await port.delete(A, key);

      const res = await fetch(await port.presignedGet(A, key, 60));
      expect(res.status).toBe(404);
    });

    it("never serves or deletes another tenant's object under the same key", async () => {
      const key = `conformance/${randomUUID()}.txt`;
      const body = Buffer.from('tenant a only');
      await port.put(A, key, body, body.length);

      const other = await fetch(await port.presignedGet(B, key, 60));
      expect(other.status).toBe(404);
      await port.delete(B, key);
      const own = await fetch(await port.presignedGet(A, key, 60));
      expect(own.status).toBe(200);
    });

    it('rejects a key that climbs out of the tenant prefix', async () => {
      const body = Buffer.from('x');
      await expect(
        port.put(A, '../conf-b/escape.txt', body, body.length),
      ).rejects.toThrow(/Invalid object key/);
    });

    it('treats deleting an absent key as success', async () => {
      await expect(port.delete(A, `conformance/${randomUUID()}`)).resolves.toBe(
        undefined,
      );
    });

    it('names what was stored last under a prefix, for its tenant only', async () => {
      const folder = `conformance/${randomUUID()}/`;
      const body = Buffer.from('x');
      expect(await port.newest(A, folder)).toBeNull();
      // Named against the order of time; stores keep whole seconds.
      for (const name of ['b.png', 'a.png']) {
        await port.put(A, folder + name, body, body.length);
        await new Promise((r) => setTimeout(r, 1_100));
      }
      await port.put(B, `${folder}c.png`, body, body.length);
      expect(await port.newest(A, folder)).toBe(`${folder}a.png`);
    });

    it('deletes everything under a prefix, and nothing beside it', async () => {
      const id = randomUUID();
      const body = Buffer.from('x');
      const put = (tenant: typeof A, key: string) =>
        port.put(tenant, key, body, body.length);
      await put(A, `conformance/${id}/1.png`);
      await put(A, `conformance/${id}/deeper/2.png`);
      await put(A, `conformance/${id}9/3.png`);
      await put(B, `conformance/${id}/1.png`);

      expect(await port.deletePrefix(A, `conformance/${id}/`)).toBe(2);

      const status = async (tenant: typeof A, key: string) =>
        (await fetch(await port.presignedGet(tenant, key, 60))).status;
      expect(await status(A, `conformance/${id}/1.png`)).toBe(404);
      expect(await status(A, `conformance/${id}/deeper/2.png`)).toBe(404);
      expect(await status(A, `conformance/${id}9/3.png`)).toBe(200);
      expect(await status(B, `conformance/${id}/1.png`)).toBe(200);
      expect(await port.deletePrefix(A, `conformance/${id}/`)).toBe(0);
    });

    it.each(['conformance', '/', '../conf-b/'])(
      'refuses the prefix %p',
      async (prefix) => {
        await expect(port.deletePrefix(A, prefix)).rejects.toThrow(
          /Invalid object key/,
        );
      },
    );

    it('reports up', async () => {
      await expect(port.health()).resolves.toMatchObject({ status: 'up' });
    });
  });
}
