import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { ObjectsModule } from '../../infrastructure/objects/objects.module';
import { RpcModule } from '../../transport/rpc/rpc.module';
import { UserController } from './controllers/user.controller';
import { UserRpcController } from './controllers/user.rpc.controller';
import { UserAvatarService } from './services/user-avatar.service';
import { UserModule } from './user.module';
import { UserDirectoryModule } from '../user-directory/user-directory.module';

/** REST /api/users/*, /api/workflows/onboarding and the public UserService RPC. */
@Module({
  imports: [
    UserModule,
    UserDirectoryModule,
    ObjectsModule.forRoot(),
    RpcModule.forRoot(),
    // Memory storage: the buffer is passed to the objects port.
    MulterModule.register({ storage: undefined }),
  ],
  controllers: [UserController],
  providers: [UserRpcController, UserAvatarService],
})
export class UserApiModule {}
