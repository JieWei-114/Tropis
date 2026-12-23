import './role';
import '../../env-bootstrap';
import { flushTracing } from '../../tracing';
import { bootstrapRole } from '../shared/bootstrap';
import { rpcSurface } from '../shared/rpc.surface';
import { AdminModule } from './admin.module';

void bootstrapRole(AdminModule, {
  flush: flushTracing,
  surfaces: [rpcSurface({ admin: true })],
});
