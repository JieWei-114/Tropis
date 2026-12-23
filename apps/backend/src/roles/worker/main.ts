import './role';
import '../../env-bootstrap';
import { flushTracing } from '../../tracing';
import { bootstrapRole } from '../shared/bootstrap';
import { WorkerModule } from './worker.module';

void bootstrapRole(WorkerModule, { flush: flushTracing });
