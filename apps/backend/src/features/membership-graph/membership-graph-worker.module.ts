import { Module, type OnModuleInit } from '@nestjs/common';
import { UserReadModels } from '../../foundation/user/services/user-read-models.service';
import { UserRebuildModule } from '../../foundation/user/user-rebuild.module';
import { MessagingModule } from '../../infrastructure/messaging/messaging.module';
import { MembershipGraphModule } from './membership-graph.module';
import { MembershipGraphProcessor } from './processors/membership-graph.processor';
import { MembershipGraphService } from './services/membership-graph.service';

/** Projects user events into the membership graph, and rebuilds it. */
@Module({
  imports: [
    MembershipGraphModule,
    MessagingModule.forRoot(),
    UserRebuildModule,
  ],
  providers: [MembershipGraphProcessor],
})
export class MembershipGraphWorkerModule implements OnModuleInit {
  constructor(
    private readonly readModels: UserReadModels,
    private readonly membership: MembershipGraphService,
  ) {}

  onModuleInit(): void {
    this.readModels.register('membership-graph', this.membership);
  }
}
