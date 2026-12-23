import './role';
import '../../env-bootstrap';
import { flushTracing } from '../../tracing';
import { AllModule } from './all.module';
import { bootstrapRole } from '../shared/bootstrap';
import { createHttpApp, httpSurface } from '../shared/http.surface';
import { rpcSurface } from '../shared/rpc.surface';

void bootstrapRole(AllModule, {
  flush: flushTracing,
  create: createHttpApp,
  surfaces: [
    httpSurface,
    rpcSurface({ public: true, admin: true, internal: true }),
  ],
});
