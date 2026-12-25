import { Module } from '@nestjs/common';
import { makeGaugeProvider } from '@willsoto/nestjs-prometheus';
import { MongooseModule } from '@nestjs/mongoose';
import { MessagingModule } from '../messaging/messaging.module';
import {
  OUTBOX_BACKLOG_METRIC,
  OUTBOX_RELAY_LAST_POLL_METRIC,
} from './outbox.constants';
import { OutboxModule } from './outbox.module';
import { OutboxLeases } from './outbox.leases';
import { OutboxRelay } from './outbox.relay';
import { OutboxLease, OutboxLeaseSchema } from './outbox.schema';

/** Worker role: the relay loop and the gauges it publishes. */
@Module({
  imports: [
    OutboxModule.forRoot(),
    MessagingModule.forRoot(),
    MongooseModule.forFeature([
      { name: OutboxLease.name, schema: OutboxLeaseSchema },
    ]),
  ],
  providers: [
    OutboxRelay,
    OutboxLeases,
    makeGaugeProvider({
      name: OUTBOX_BACKLOG_METRIC,
      help: 'Outbox rows currently in each open status',
      labelNames: ['status'],
    }),
    makeGaugeProvider({
      name: OUTBOX_RELAY_LAST_POLL_METRIC,
      help: 'Unix timestamp of the last completed outbox relay poll',
    }),
  ],
})
export class OutboxRelayModule {}
