import { Module, type OnModuleInit } from '@nestjs/common';
import { UserReadModels } from '../../foundation/user/services/user-read-models.service';
import { UserReadModelsModule } from '../../foundation/user/user-read-models.module';
import { MembershipGraphModule } from './membership-graph.module';
import { MembershipGraphService } from './services/membership-graph.service';

/** Offers the membership graph to the rebuild job, in the process that runs it. */
@Module({ imports: [MembershipGraphModule, UserReadModelsModule] })
export class MembershipGraphRebuildModule implements OnModuleInit {
  constructor(
    private readonly readModels: UserReadModels,
    private readonly membership: MembershipGraphService,
  ) {}

  onModuleInit(): void {
    this.readModels.register('membership-graph', this.membership);
  }
}
