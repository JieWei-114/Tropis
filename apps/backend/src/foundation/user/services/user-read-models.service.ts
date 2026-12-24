import { Injectable } from '@nestjs/common';
import type { RebuildableProjection } from '../constants/user-effects.constants';
import type { UserReadModel } from '../interfaces/user-read-model.interface';

/**
 * The read models other units keep of the users. Their unit registers them as
 * it starts, since this one may not import a feature.
 */
@Injectable()
export class UserReadModels {
  private readonly models = new Map<string, UserReadModel>();

  register(name: RebuildableProjection, model: UserReadModel): void {
    this.models.set(name, model);
  }

  find(name: string): UserReadModel | undefined {
    return this.models.get(name);
  }
}
