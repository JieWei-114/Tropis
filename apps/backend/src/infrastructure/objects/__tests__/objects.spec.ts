import { S3Client } from '@aws-sdk/client-s3';
import { CapabilityDisabledError } from '../../capability';
import { DisabledObjectsAdapter } from '../adapters/disabled/disabled-objects.adapter';
import { S3ObjectsAdapter } from '../adapters/s3/s3-objects.adapter';
import { toTenantId } from '../../../kernel/keyspace';

const T = toTenantId('acme');

const refusal = (httpStatusCode: number) =>
  Object.assign(new Error('refused'), { $metadata: { httpStatusCode } });

// What a real store does with these calls is the conformance suite's
// (test/conformance); here is what the adapter makes of the answers.
describe('S3ObjectsAdapter', () => {
  const send = jest.spyOn(S3Client.prototype, 'send') as unknown as jest.Mock<
    Promise<unknown>,
    [{ input: Record<string, unknown> }]
  >;
  const sent = () =>
    send.mock.calls.map(([c]) => [c.constructor.name, c.input] as const);
  const adapterIn = (region: string) =>
    new S3ObjectsAdapter({
      endPoint: 'localhost',
      port: 9000,
      useSSL: false,
      accessKey: 'a',
      secretKey: 's',
      region,
      bucket: 'app-uploads',
    });
  const adapter = adapterIn('us-east-1');

  beforeEach(() => send.mockReset());
  afterAll(() => send.mockRestore());

  it('creates the bucket on init only when the store has none', async () => {
    send.mockResolvedValueOnce({});
    await adapter.onModuleInit();
    expect(sent().map(([name]) => name)).toEqual(['HeadBucketCommand']);

    send.mockRejectedValueOnce(refusal(404)).mockResolvedValueOnce({});
    await adapterIn('eu-west-1').onModuleInit();
    expect(sent().at(-1)).toEqual([
      'CreateBucketCommand',
      {
        Bucket: 'app-uploads',
        CreateBucketConfiguration: { LocationConstraint: 'eu-west-1' },
      },
    ]);
  });

  it.each([refusal(403), new Error('ECONNREFUSED')])(
    'neither fails boot nor reports up nor makes a bucket on: %s',
    async (err) => {
      send.mockRejectedValue(err);
      await expect(adapter.onModuleInit()).resolves.toBeUndefined();
      await expect(adapter.health()).resolves.toMatchObject({
        status: 'down',
        adapter: 's3',
      });
      expect(sent().map(([name]) => name)).not.toContain('CreateBucketCommand');
    },
  );

  // Reproduces the gap: keys were bucket-global, so nothing but a path
  // convention kept one tenant's avatars from another's.
  it("puts an object under the tenant's prefix with its content type", async () => {
    send.mockResolvedValue({});
    await expect(
      adapter.put(T, 'avatars/u/1.png', Buffer.from('data'), 4, 'image/png'),
    ).resolves.toEqual({ bucket: 'app-uploads', key: 'avatars/u/1.png' });
    expect(sent()[0][1]).toMatchObject({
      Key: 't.acme/avatars/u/1.png',
      ContentLength: 4,
      ContentType: 'image/png',
    });
  });

  it.each(['../x', '/abs', 'a//b', ''])('rejects the key %p', async (key) => {
    await expect(adapter.presignedGet(T, key, 60)).rejects.toThrow(
      /Invalid object key/,
    );
  });

  // S3 answers 200 and names the keys it kept: taken as success, a person's
  // pictures would stay behind an erasure reported as done.
  it('deletes a long prefix in batches, and fails when some were kept', async () => {
    const keys = Array.from({ length: 1001 }, (_, i) => `t.acme/a/${i}`);
    const list = (from: number, to: number, next?: string) => ({
      Contents: keys.slice(from, to).map((Key) => ({ Key })),
      IsTruncated: next !== undefined,
      NextContinuationToken: next,
    });
    send
      .mockResolvedValueOnce(list(0, 1000, 'more'))
      .mockResolvedValueOnce(list(1000, 1001))
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ Errors: [{ Code: 'AccessDenied' }] });

    await expect(adapter.deletePrefix(T, 'a/')).rejects.toThrow(
      '1 of 1001 objects could not be deleted (AccessDenied)',
    );
    expect(sent()[0][1]).toMatchObject({ Prefix: 't.acme/a/' });
    const batches = sent()
      .filter(([name]) => name === 'DeleteObjectsCommand')
      .map(([, i]) => (i.Delete as { Objects: unknown[] }).Objects.length);
    expect(batches).toEqual([1000, 1]);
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
