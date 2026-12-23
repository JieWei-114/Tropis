import { Module } from '@nestjs/common';
import { RpcModule } from '../../transport/rpc/rpc.module';
import { ApiKeysModule } from './api-keys.module';
import { ApiKeyAdminRpcController } from './controllers/api-key-admin.rpc.controller';

/** The ApiKeyAdminService RPC. */
@Module({
  imports: [ApiKeysModule, RpcModule.forRoot()],
  providers: [ApiKeyAdminRpcController],
})
export class ApiKeysApiModule {}
