import '../../../config/__tests__/example-env';
import '../role';
import 'reflect-metadata';
import type { DynamicModule, ForwardReference, Type } from '@nestjs/common';
import { MetadataScanner } from '@nestjs/core';
import { EVENT_HANDLER_METADATA } from '../../../infrastructure/messaging/event-handler.decorator';
import { EventHandlersService } from '../../../infrastructure/messaging/event-handlers.service';
import { JOB_HANDLER_METADATA } from '../../../infrastructure/jobs/job-handler.decorator';
import { BullmqWorkersService } from '../../../infrastructure/jobs/adapters/bullmq/bullmq-workers.service';
import { OutboxRelay } from '../../../infrastructure/outbox/outbox.relay';
import { TemporalWorkerService } from '../../../infrastructure/workflow/adapters/temporal/temporal-worker.service';
import type { WorkerProfile } from '../../../kernel/observability/service-info';
import { MembershipGraphRebuildModule } from '../../../features/membership-graph/membership-graph-rebuild.module';
import { UserRebuildJob } from '../../../foundation/user/processors/user-rebuild.job';
import { WorkerModule } from '../worker.module';

type Import = Type | DynamicModule | ForwardReference | Promise<DynamicModule>;

/** Every provider class a module brings into the process, modules included. */
async function providersOf(root: DynamicModule): Promise<Set<Type>> {
  const found = new Set<Type>();
  const seen = new Set<unknown>();
  const queue: Import[] = [root];
  for (let next = queue.pop(); next; next = queue.pop()) {
    if (seen.has(next)) continue;
    seen.add(next);
    const entry = await next;
    const dynamic = 'module' in entry ? entry : undefined;
    const type = (dynamic?.module ?? entry) as Type;
    found.add(type);
    const list = <T>(key: 'imports' | 'providers') => [
      ...((dynamic?.[key] ?? []) as T[]),
      ...((Reflect.getMetadata(key, type) ?? []) as T[]),
    ];
    queue.push(...list<Import>('imports'));
    for (const provider of list<Type | { useClass?: Type }>('providers')) {
      if (typeof provider === 'function') found.add(provider);
      else if (provider.useClass) found.add(provider.useClass);
    }
  }
  return found;
}

const handlesEvents = (provider: Type) =>
  new MetadataScanner()
    .getAllMethodNames(provider.prototype as object)
    .some((name) =>
      Reflect.hasMetadata(
        EVENT_HANDLER_METADATA,
        (provider.prototype as Record<string, object>)[name],
      ),
    );
const handlesJobs = (provider: Type) =>
  Reflect.hasMetadata(JOB_HANDLER_METADATA, provider);

const names = (providers: Iterable<Type>) =>
  [...providers].map((p) => p.name).sort();

describe('worker profiles', () => {
  const RUNNERS: Record<WorkerProfile, Type> = {
    relay: OutboxRelay,
    events: EventHandlersService,
    jobs: BullmqWorkersService,
    workflows: TemporalWorkerService,
  } as Record<WorkerProfile, Type>;

  it.each(Object.keys(RUNNERS) as WorkerProfile[])(
    '%s starts its own work and nobody else’s',
    async (profile) => {
      const providers = await providersOf(WorkerModule.forProfile(profile));

      expect(
        Object.values(RUNNERS).filter((runner) => providers.has(runner)),
      ).toEqual([RUNNERS[profile]]);
    },
  );

  // A handler added to the wrong list would run on a laptop, where one
  // process has them all, and never in a cluster.
  it('leave no handler without a profile that runs it', async () => {
    const all = [...(await providersOf(WorkerModule.forProfile()))];
    const events = await providersOf(WorkerModule.forProfile('events'));
    const jobs = await providersOf(WorkerModule.forProfile('jobs'));

    expect(all.filter(handlesEvents).length).toBeGreaterThan(5);
    expect(names([...events].filter(handlesEvents))).toEqual(
      names(all.filter(handlesEvents)),
    );
    expect(all.filter(handlesJobs).length).toBeGreaterThan(3);
    expect(names([...jobs].filter(handlesJobs))).toEqual(
      names(all.filter(handlesJobs)),
    );
  });

  // The job finds the graph by name, so nothing else notices it is missing.
  it('offers the membership graph where the rebuild job runs', async () => {
    const jobs = await providersOf(WorkerModule.forProfile('jobs'));

    expect(jobs.has(UserRebuildJob)).toBe(true);
    expect(jobs.has(MembershipGraphRebuildModule)).toBe(true);
  });
});
