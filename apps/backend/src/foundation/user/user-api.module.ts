import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { AuditModule } from '../../common/audit/audit.module';
import { HumanCheckModule } from '../../infrastructure/human-check/human-check.module';
import { ObjectsModule } from '../../infrastructure/objects/objects.module';
import { RpcModule } from '../../transport/rpc/rpc.module';
import { UserController } from './controllers/user.controller';
import { UserRpcController } from './controllers/user.rpc.controller';
import { UserAvatarService } from './services/user-avatar.service';
import { UserModule } from './user.module';

/** Avatars over REST (/api/users/:id/avatar) and the public UserService RPC. */
@Module({
  imports: [
    UserModule,
    AuditModule,
    ObjectsModule.forRoot(),
    RpcModule.forRoot(),
    // SignUp is marked @RequireHumanCheck.
    HumanCheckModule.forRoot(),
    // Memory storage: the buffer is passed to the objects port.
    MulterModule.register({ storage: undefined }),
  ],
  controllers: [UserController],
  providers: [UserRpcController, UserAvatarService],
})
export class UserApiModule {}
