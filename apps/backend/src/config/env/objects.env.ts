import * as Joi from 'joi';
import { connection } from './rules';

/** Object storage. */
export const objectsEnv = {
  // `s3`: any S3-compatible store. `minio` is its former name, still
  // accepted and read as `s3` so existing deployments keep working.
  // (replace runs before the valid() check, which would otherwise end
  // validation on `minio` before any later rule could rename it).
  OBJECTS_ADAPTER: Joi.string()
    .replace(/^minio$/, 's3')
    .valid('s3', 'disabled')
    .default('s3'),

  // S3-compatible object storage (OBJECTS_ADAPTER=s3): AWS S3, R2, GCS
  // interop, or SeaweedFS locally. Formerly MINIO_*, still read for one release
  // (config/renamed-keys.ts).
  S3_ENDPOINT: connection(Joi.string(), 'localhost', 'the S3 endpoint host', {
    key: 'OBJECTS_ADAPTER',
    is: Joi.valid('s3', 'minio'),
  }),
  S3_PORT: Joi.number().default(9900),
  S3_USE_SSL: Joi.string().valid('true', 'false').default('false'),
  S3_ACCESS_KEY: connection(Joi.string(), 'tropis', 'the S3 access key', {
    key: 'OBJECTS_ADAPTER',
    is: Joi.valid('s3', 'minio'),
  }),
  S3_SECRET_KEY: connection(
    Joi.string(),
    'tropis_dev_password',
    'the S3 secret key',
    { key: 'OBJECTS_ADAPTER', is: Joi.valid('s3', 'minio') },
  ),
  // AWS S3 signs for the bucket's own region; most other stores take any name.
  S3_REGION: Joi.string().default('us-east-1'),
  S3_BUCKET: Joi.string().default('app-uploads'),
} satisfies Joi.SchemaMap;
