import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import { ownerOf } from '../../../../config/data-owners';

/**
 * Refuses a model on a collection no unit owns (config/data-owners.ts), or a
 * second model on a collection another already writes. Every model is
 * compiled by the time the application bootstraps (MongooseModule.forFeature
 * builds them as providers), so a model registered under a string name, or
 * an inline schema pointed at another unit's collection, stops the boot
 * instead of reaching data it does not own.
 */
export function assertCollectionOwners(models: Connection['models']): void {
  const byCollection = new Map<string, string>();
  for (const [name, model] of Object.entries(models)) {
    const collection = model.collection.collectionName;
    if (!ownerOf('mongo', collection)) {
      throw new Error(
        `Model ${name} writes collection "${collection}", which no unit owns in config/data-owners.ts`,
      );
    }
    const other = byCollection.get(collection);
    if (other) {
      throw new Error(
        `Models ${other} and ${name} both write collection "${collection}"; one unit, one model per collection`,
      );
    }
    byCollection.set(collection, name);
  }
}

@Injectable()
export class CollectionOwnersCheck implements OnApplicationBootstrap {
  constructor(
    @Inject(getConnectionToken()) private readonly connection: Connection,
  ) {}

  onApplicationBootstrap(): void {
    assertCollectionOwners(this.connection.models);
  }
}
