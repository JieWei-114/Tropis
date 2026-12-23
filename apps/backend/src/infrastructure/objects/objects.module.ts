import { DynamicModule, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { selectAdapter, measured } from '../capability';
import { DisabledObjectsAdapter } from './adapters/disabled/disabled-objects.adapter';
import { S3ObjectsAdapter } from './adapters/s3/s3-objects.adapter';
import { ObjectsHealthIndicator } from './objects.health';
import { OBJECTS, OBJECTS_ADAPTERS, type ObjectsPort } from './objects.port';

/** Provides OBJECTS (ObjectsPort), adapter chosen by OBJECTS_ADAPTER. */
@Module({})
export class ObjectsModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (ObjectsModule.root ??= {
      module: ObjectsModule,
      providers: [
        {
          provide: OBJECTS,
          inject: [ConfigService],
          useFactory: (config: ConfigService): ObjectsPort => {
            const adapter = selectAdapter(
              'OBJECTS_ADAPTER',
              config.get<string>('OBJECTS_ADAPTER'),
              OBJECTS_ADAPTERS,
              's3',
            );
            if (adapter === 'disabled') return new DisabledObjectsAdapter();
            return measured(
              'objects',
              adapter,
              new S3ObjectsAdapter({
                endPoint: config.getOrThrow('S3_ENDPOINT'),
                port: Number(config.getOrThrow<number>('S3_PORT')),
                useSSL: config.getOrThrow('S3_USE_SSL') === 'true',
                accessKey: config.getOrThrow('S3_ACCESS_KEY'),
                secretKey: config.getOrThrow('S3_SECRET_KEY'),
                bucket: config.getOrThrow('S3_BUCKET'),
              }),
            );
          },
        },
        ObjectsHealthIndicator,
      ],
      exports: [OBJECTS, ObjectsHealthIndicator],
    });
  }
}
