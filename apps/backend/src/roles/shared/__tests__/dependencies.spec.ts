import '../../../config/__tests__/example-env';
import '../../all/role';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AdminModule } from '../../admin/admin.module';
import { AllModule } from '../../all/all.module';
import { InternalModule } from '../../internal/internal.module';
import { PublicModule } from '../../public/public.module';
import { RealtimeRoleModule } from '../../realtime/realtime.module';
import { SchedulerModule } from '../../scheduler/scheduler.module';
import { WorkerModule } from '../../worker/worker.module';
import type { Type } from '@nestjs/common';

const ROLES: [string, Type][] = [
  ['all', AllModule],
  ['public', PublicModule],
  ['admin', AdminModule],
  ['internal', InternalModule],
  ['realtime', RealtimeRoleModule],
  ['scheduler', SchedulerModule],
  ['worker', WorkerModule],
];

// A constructor that asks for what its module does not import compiles, passes
// every unit test, and stops the process at startup.
it.each(ROLES)('%s has every dependency it asks for', async (_name, root) => {
  // Preview: resolves the whole graph and creates nothing, so no store is asked.
  const app = await NestFactory.createApplicationContext(root, {
    preview: true,
    abortOnError: false,
    logger: false,
  });
  await app.close();
});
