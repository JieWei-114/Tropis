import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { UserModule } from '../../foundation/user/user.module';
import { DataKeysModule } from '../../infrastructure/crypto/data-keys.module';
import { RpcModule } from '../../transport/rpc/rpc.module';
import { PointsAdminRpcController } from './controllers/points-admin.rpc.controller';
import { PointsKeysModule } from './points-keys.module';
import { PointsEventsRepository } from './repositories/points-events.repository';
import { PointsSnapshotsRepository } from './repositories/points-snapshots.repository';
import {
  PointsEventDoc,
  PointsEventSchema,
  PointsSnapshotDoc,
  PointsSnapshotSchema,
} from './schemas/points.schema';
import { PointsLedgerService } from './services/points-ledger.service';
import { PointsNotesService } from './services/points-notes.service';

/** The ledger and its admin-tier PointsAdminService RPC (admin role). */
@Module({
  imports: [
    PointsKeysModule,
    DataKeysModule.forRoot(),
    UserModule,
    RpcModule.forRoot(),
    MongooseModule.forFeature([
      { name: PointsEventDoc.name, schema: PointsEventSchema },
      { name: PointsSnapshotDoc.name, schema: PointsSnapshotSchema },
    ]),
  ],
  providers: [
    PointsEventsRepository,
    PointsSnapshotsRepository,
    PointsNotesService,
    PointsLedgerService,
    PointsAdminRpcController,
  ],
})
export class PointsAdminModule {}
