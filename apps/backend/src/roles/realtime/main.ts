import './role';
import '../../env-bootstrap';
import { flushTracing } from '../../tracing';
import { bootstrapRole } from '../shared/bootstrap';
import { createHttpApp, httpSurface } from '../shared/http.surface';
import { realtimeSurface } from '../shared/realtime.surface';
import { RealtimeRoleModule } from './realtime.module';

void bootstrapRole(RealtimeRoleModule, {
  flush: flushTracing,
  create: createHttpApp,
  surfaces: [httpSurface, realtimeSurface],
});
