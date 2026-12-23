import './role';
import '../../env-bootstrap';
import { flushTracing } from '../../tracing';
import { bootstrapRole } from '../shared/bootstrap';
import { SchedulerModule } from './scheduler.module';

void bootstrapRole(SchedulerModule, { flush: flushTracing });
