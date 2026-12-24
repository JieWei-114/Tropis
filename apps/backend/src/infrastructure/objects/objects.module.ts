import { DynamicModule, Module } from '@nestjs/common';
import { adapter, defineCapability } from '../capability';
import { DisabledObjectsAdapter } from './adapters/disabled/disabled-objects.adapter';
import { S3ObjectsAdapter } from './adapters/s3/s3-objects.adapter';
import { ObjectsHealthIndicator } from './objects.health';
import {
  OBJECTS,
  type ObjectsAdapterName,
  type ObjectsPort,
} from './objects.port';

/** Provides OBJECTS (ObjectsPort), adapter chosen by OBJECTS_ADAPTER. */
@Module({})
export class ObjectsModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (ObjectsModule.root ??= defineCapability<
      ObjectsPort,
      ObjectsAdapterName
    >({
      module: ObjectsModule,
      capability: 'objects',
      token: OBJECTS,
      selector: 'OBJECTS_ADAPTER',
      fallback: 's3',
      adapters: {
        s3: adapter({
          create: (config) =>
            new S3ObjectsAdapter({
              endPoint: config.getOrThrow('S3_ENDPOINT'),
              port: Number(config.getOrThrow<number>('S3_PORT')),
              useSSL: config.getOrThrow('S3_USE_SSL') === 'true',
              accessKey: config.getOrThrow('S3_ACCESS_KEY'),
              secretKey: config.getOrThrow('S3_SECRET_KEY'),
              region: config.getOrThrow('S3_REGION'),
              bucket: config.getOrThrow('S3_BUCKET'),
            }),
        }),
        disabled: adapter({ create: () => new DisabledObjectsAdapter() }),
      },
      exports: [ObjectsHealthIndicator],
    }));
  }
}
