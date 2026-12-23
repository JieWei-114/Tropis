import { Module } from '@nestjs/common';
import { RpcModule } from '../../transport/rpc/rpc.module';
import { OnboardingModule } from '../onboarding/onboarding.module';
import { UserDirectoryModule } from '../user-directory/user-directory.module';
import { UserAdminRpcController } from './controllers/user-admin.rpc.controller';
import { UserModule } from './user.module';

/** The admin-tier UserAdminService RPC, served by the admin role. */
@Module({
  imports: [
    UserModule,
    UserDirectoryModule,
    OnboardingModule,
    RpcModule.forRoot(),
  ],
  providers: [UserAdminRpcController],
})
export class UserAdminModule {}
