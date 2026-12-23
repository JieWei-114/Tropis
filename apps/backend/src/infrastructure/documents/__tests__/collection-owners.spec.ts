import type { Connection } from 'mongoose';
import { assertCollectionOwners } from '../adapters/mongoose/collection-owners';

/** A connection's model table, each model writing `collection`. */
function models(entries: Record<string, string>): Connection['models'] {
  return Object.fromEntries(
    Object.entries(entries).map(([name, collection]) => [
      name,
      { collection: { collectionName: collection } },
    ]),
  ) as unknown as Connection['models'];
}

describe('assertCollectionOwners', () => {
  it('accepts models on the collections their units own', () => {
    expect(() =>
      assertCollectionOwners(
        models({ User: 'users', Outbox: 'outbox', OutboxHead: 'outbox_heads' }),
      ),
    ).not.toThrow();
  });

  // A model compiled from a string name or an inline schema reaches a
  // collection no unit declared: the boot stops instead.
  it('refuses a model on a collection no unit owns', () => {
    expect(() =>
      assertCollectionOwners(models({ Scratch: 'scratch' })),
    ).toThrow(
      'Model Scratch writes collection "scratch", which no unit owns in config/data-owners.ts',
    );
  });

  // Another unit pointing its own schema at `users` would bypass the user
  // unit's repository; two models on one collection is that case.
  it('refuses a second model on an owned collection', () => {
    expect(() =>
      assertCollectionOwners(models({ User: 'users', Member: 'users' })),
    ).toThrow('Models User and Member both write collection "users"');
  });
});
