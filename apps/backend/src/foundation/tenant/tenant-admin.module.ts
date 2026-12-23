import { Module } from '@nestjs/common';
import { TenantAdminRpcController } from './controllers/tenant-admin.rpc.controller';
import { TenantDirectoryModule } from './tenant-directory.module';

/** The admin-tier TenantAdminService RPC, served by the admin role. */
@Module({
  imports: [TenantDirectoryModule],
  providers: [TenantAdminRpcController],
})
export class TenantAdminModule {}
