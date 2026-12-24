import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { PointsKeysRepository } from './repositories/points-keys.repository';
import { PointsKeyDoc, PointsKeySchema } from './schemas/points.schema';

/**
 * The wrapped keys alone: the admin role opens them, the worker role can only
 * destroy one.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: PointsKeyDoc.name, schema: PointsKeySchema },
    ]),
  ],
  providers: [PointsKeysRepository],
  exports: [PointsKeysRepository],
})
export class PointsKeysModule {}
