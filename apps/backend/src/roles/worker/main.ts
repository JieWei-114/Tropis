import './role';
import '../../env-bootstrap';
import { flushTracing } from '../../tracing';
import { serviceInfo } from '../../kernel/observability/service-info';
import { bootstrapRole } from '../shared/bootstrap';
import { WorkerModule } from './worker.module';

void bootstrapRole(WorkerModule.forProfile(serviceInfo().profile), {
  flush: flushTracing,
});
