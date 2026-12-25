import { Module } from '@nestjs/common';
import { JobsModule } from '../jobs/jobs.module';
import { OUTBOX_MAINTENANCE_QUEUE } from './outbox.constants';
import { OutboxModule } from './outbox.module';
import { OutboxSweepJob } from './outbox-sweep.job';

/** Worker role: the job OutboxScheduleModule enqueues. */
@Module({
  imports: [
    OutboxModule.forRoot(),
    JobsModule.forFeature([OUTBOX_MAINTENANCE_QUEUE]),
  ],
  providers: [OutboxSweepJob],
})
export class OutboxSweepModule {}
