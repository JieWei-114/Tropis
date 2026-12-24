import { Module } from '@nestjs/common';
import { UserReadModels } from './services/user-read-models.service';

/** Where another unit registers its read model of the users, and the rebuild finds it. */
@Module({ providers: [UserReadModels], exports: [UserReadModels] })
export class UserReadModelsModule {}
