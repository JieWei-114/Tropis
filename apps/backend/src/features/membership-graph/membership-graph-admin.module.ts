import { Module } from '@nestjs/common';
import { UserModule } from '../../foundation/user/user.module';
import { RpcModule } from '../../transport/rpc/rpc.module';
import { MembershipAdminRpcController } from './controllers/membership-admin.rpc.controller';
import { MembershipGraphModule } from './membership-graph.module';

/** The admin-tier MembershipAdminService RPC, served by the admin role. */
@Module({
  imports: [MembershipGraphModule, UserModule, RpcModule.forRoot()],
  providers: [MembershipAdminRpcController],
})
export class MembershipGraphAdminModule {}
