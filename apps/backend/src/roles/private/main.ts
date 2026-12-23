import './role';
import '../../env-bootstrap';
import { flushTracing } from '../../tracing';
import { bootstrapRole } from '../shared/bootstrap';
import { rpcSurface } from '../shared/rpc.surface';
import { PrivateModule } from './private.module';

void bootstrapRole(PrivateModule, {
  flush: flushTracing,
  surfaces: [rpcSurface({ internal: true })],
});
