import './role';
import '../../env-bootstrap';
import { flushTracing } from '../../tracing';
import { bootstrapRole } from '../shared/bootstrap';
import { rpcSurface } from '../shared/rpc.surface';
import { InternalModule } from './internal.module';

void bootstrapRole(InternalModule, {
  flush: flushTracing,
  surfaces: [rpcSurface({ internal: true })],
});
