import { Readable } from 'stream';
import { CapabilityDisabledError } from '../../capability';
import { DisabledObjectsAdapter } from '../adapters/disabled/disabled-objects.adapter';
import { S3ObjectsAdapter } from '../adapters/s3/s3-objects.adapter';
import { toTenantId } from '../../../kernel/keyspace';

const T = toTenantId('acme');

describe('S3ObjectsAdapter', () => {
  const client = {
    bucketExists: jest.fn(),
    makeBucket: jest.fn().mockResolvedValue(undefined),
    putObject: jest.fn().mockResolvedValue({ etag: 'abc' }),
    presignedGetObject: jest.fn().mockResolvedValue('http://signed'),
    removeObject: jest.fn().mockResolvedValue(undefined),
    listObjectsV2: jest.fn(),
    removeObjects: jest.fn(),
  };
  const adapter = new S3ObjectsAdapter(
    {
      endPoint: 'localhost',
      port: 9000,
      useSSL: false,
      accessKey: 'a',
      secretKey: 's',
      bucket: 'app-uploads',
    },
    client as never,
  );

  beforeEach(() => jest.clearAllMocks());

  it('creates the bucket on init only if it does not exist', async () => {
    client.bucketExists.mockResolvedValueOnce(true);
    await adapter.onModuleInit();
    expect(client.makeBucket).not.toHaveBeenCalled();
    client.bucketExists.mockResolvedValueOnce(false);
    await adapter.onModuleInit();
    expect(client.makeBucket).toHaveBeenCalledWith('app-uploads', 'us-east-1');
  });

  it('neither fails boot nor reports up when the server is unreachable', async () => {
    client.bucketExists.mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(adapter.onModuleInit()).resolves.toBeUndefined();
    await expect(adapter.health()).resolves.toMatchObject({
      status: 'down',
      adapter: 's3',
    });
  });

  // Reproduces the gap: keys were bucket-global, so nothing but a path
  // convention kept one tenant's avatars from another's.
  it("puts an object under the tenant's prefix with its content type", async () => {
    await expect(
      adapter.put(T, 'avatars/u/1.png', Buffer.from('data'), 4, 'image/png'),
    ).resolves.toEqual({ bucket: 'app-uploads', key: 'avatars/u/1.png' });
    expect(client.putObject).toHaveBeenCalledWith(
      'app-uploads',
      't.acme/avatars/u/1.png',
      expect.any(Buffer),
      4,
      { 'Content-Type': 'image/png' },
    );
  });

  it('presigns a GET for the tenant key, passing on the disposition', async () => {
    await expect(adapter.presignedGet(T, 'k', 60)).resolves.toBe(
      'http://signed',
    );
    expect(client.presignedGetObject).toHaveBeenLastCalledWith(
      'app-uploads',
      't.acme/k',
      60,
    );
    await adapter.presignedGet(T, 'k', 60, {
      contentDisposition: 'attachment; filename="a.png"',
    });
    expect(client.presignedGetObject).toHaveBeenLastCalledWith(
      'app-uploads',
      't.acme/k',
      60,
      { 'response-content-disposition': 'attachment; filename="a.png"' },
    );
  });

  it.each(['../x', '/abs', 'a//b', ''])('rejects the key %p', async (key) => {
    await expect(adapter.presignedGet(T, key, 60)).rejects.toThrow(
      /Invalid object key/,
    );
  });

  // S3 answers 200 and names the keys it kept: taken as success, a person's
  // pictures would stay behind an erasure reported as done.
  it('fails when the store kept some of the objects under a prefix', async () => {
    client.listObjectsV2.mockReturnValue(
      Readable.from([{ name: 't.acme/a/1' }, { name: 't.acme/a/2' }]),
    );
    client.removeObjects.mockResolvedValue([
      null,
      { Error: { Code: 'AccessDenied' } },
    ]);
    await expect(adapter.deletePrefix(T, 'a/')).rejects.toThrow(
      '1 of 2 objects could not be deleted (AccessDenied)',
    );
    expect(client.listObjectsV2).toHaveBeenCalledWith(
      'app-uploads',
      't.acme/a/',
      true,
    );
  });
});

describe('DisabledObjectsAdapter', () => {
  it('rejects calls and reports disabled', async () => {
    const adapter = new DisabledObjectsAdapter();
    await expect(adapter.put()).rejects.toBeInstanceOf(CapabilityDisabledError);
    await expect(adapter.health()).resolves.toMatchObject({
      status: 'disabled',
    });
  });
});
