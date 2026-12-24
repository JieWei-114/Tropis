import { Module } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { EventHandlersService } from './event-handlers.service';
import { MessagingModule } from './messaging.module';

/** Worker role: a consumer for every @EventHandler method in the process. */
@Module({
  imports: [DiscoveryModule, MessagingModule.forRoot()],
  providers: [EventHandlersService],
})
export class EventHandlersModule {}
