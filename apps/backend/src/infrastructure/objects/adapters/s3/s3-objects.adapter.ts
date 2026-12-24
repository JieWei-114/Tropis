import { OnModuleInit } from '@nestjs/common';
import type { Readable } from 'stream';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
  paginateListObjectsV2,
  type BucketLocationConstraint,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createLogger } from '../../../../kernel/observability/logger';
import { probeCapability, type CapabilityHealth } from '../../../capability';
import type { TenantId } from '../../../../kernel/keyspace';
import {
  tenantObjectKey,
  tenantObjectPrefix,
  type ObjectsPort,
  type StoredObject,
  type PresignedGetOptions,
} from '../../objects.port';

export interface S3Options {
  endPoint: string;
  port: number;
  useSSL: boolean;
  accessKey: string;
  secretKey: string;
  bucket: string;
  region: string;
}

/** The region S3 itself assumes; other stores ignore the name. */
const DEFAULT_REGION = 'us-east-1';

/** The most keys S3 takes in one DeleteObjects call, and lists per page. */
const PAGE = 1000;

/** ObjectsPort over any S3-compatible server. */
export class S3ObjectsAdapter implements ObjectsPort, OnModuleInit {
  private readonly logger = createLogger('objects');
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly region: string;

  constructor(options: S3Options) {
    this.bucket = options.bucket;
    this.region = options.region;
    this.client = new S3Client({
      endpoint: `${options.useSSL ? 'https' : 'http'}://${options.endPoint}:${options.port}`,
      region: this.region,
      credentials: {
        accessKeyId: options.accessKey,
        secretAccessKey: options.secretKey,
      },
      // <host>/<bucket>, which every store answers; <bucket>.<host> needs a
      // DNS name per bucket.
      forcePathStyle: true,
      // The SDK adds a CRC32 to every upload by default, which is newer than
      // some S3-compatible stores.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.ensureBucket();
      this.logger.info('ready', 'Object storage ready', {
        'objects.bucket': this.bucket,
      });
    } catch (err) {
      this.logger.warn(
        'unreachable',
        'Object storage is not reachable on startup; file storage is unavailable',
        {},
        err,
      );
    }
  }

  async put(
    tenantId: TenantId,
    key: string,
    data: Buffer | Readable,
    size: number,
    contentType = 'application/octet-stream',
  ): Promise<StoredObject> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: tenantObjectKey(tenantId, key),
        Body: data,
        ContentLength: size,
        ContentType: contentType,
      }),
    );
    return { bucket: this.bucket, key };
  }

  // async, so a refused key rejects like every other failure.
  async presignedGet(
    tenantId: TenantId,
    key: string,
    expirySeconds: number,
    options: PresignedGetOptions = {},
  ): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: tenantObjectKey(tenantId, key),
        ResponseContentDisposition: options.contentDisposition,
      }),
      { expiresIn: expirySeconds },
    );
  }

  async delete(tenantId: TenantId, key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: tenantObjectKey(tenantId, key),
      }),
    );
  }

  async newest(tenantId: TenantId, prefix: string): Promise<string | null> {
    let newest: { key: string; at: number } | null = null;
    for await (const { Key: key, LastModified } of this.list(
      tenantId,
      prefix,
    )) {
      const at = LastModified?.getTime() ?? 0;
      if (key && (!newest || at > newest.at)) newest = { key, at };
    }
    // Without the tenant's part, as the caller wrote it.
    return (
      newest && newest.key.slice(tenantObjectKey(tenantId, 'x').length - 1)
    );
  }

  private async *list(tenantId: TenantId, prefix: string) {
    const pages = paginateListObjectsV2(
      { client: this.client, pageSize: PAGE },
      { Bucket: this.bucket, Prefix: tenantObjectPrefix(tenantId, prefix) },
    );
    for await (const page of pages) yield* page.Contents ?? [];
  }

  async deletePrefix(tenantId: TenantId, prefix: string): Promise<number> {
    const keys: string[] = [];
    for await (const { Key } of this.list(tenantId, prefix)) {
      if (Key) keys.push(Key);
    }

    // S3 answers 200 with the keys it could not delete in the body, so a
    // partial failure has to be looked for.
    const failed: Array<{ Code?: string }> = [];
    for (let i = 0; i < keys.length; i += PAGE) {
      const { Errors } = await this.client.send(
        new DeleteObjectsCommand({
          Bucket: this.bucket,
          Delete: {
            Objects: keys.slice(i, i + PAGE).map((Key) => ({ Key })),
            Quiet: true,
          },
        }),
      );
      failed.push(...(Errors ?? []));
    }
    if (failed.length > 0) {
      throw new Error(
        `${failed.length} of ${keys.length} objects could not be deleted (${failed[0].Code ?? 'unknown'})`,
      );
    }
    return keys.length;
  }

  /** Reachable, and the bucket exists (created when missing). */
  health(): Promise<CapabilityHealth> {
    return probeCapability('s3', () => this.ensureBucket());
  }

  onModuleDestroy(): void {
    this.client.destroy();
  }

  private async ensureBucket(): Promise<void> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
      return;
    } catch (err) {
      // Only "no such bucket" is ours to fix; refused or unreachable is not.
      if (statusOf(err) !== 404) throw err;
    }
    await this.client.send(
      new CreateBucketCommand({
        Bucket: this.bucket,
        // S3 refuses its own default region as a constraint.
        ...(this.region === DEFAULT_REGION
          ? {}
          : {
              CreateBucketConfiguration: {
                LocationConstraint: this.region as BucketLocationConstraint,
              },
            }),
      }),
    );
    this.logger.info('bucket-created', 'Object storage bucket created', {
      'objects.bucket': this.bucket,
    });
  }
}

const statusOf = (err: unknown): number | undefined =>
  (err as { $metadata?: { httpStatusCode?: number } }).$metadata
    ?.httpStatusCode;
