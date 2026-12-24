import type { ConfigService } from '@nestjs/config';
import type { EventEnvelope } from '@tropis/contracts-events';
import { toTenantId } from '../../../kernel/keyspace';
import { TenantContext } from '../../../kernel/tenant/tenant.context';
import type { CachePort } from '../../../infrastructure/cache/cache.port';
import {
  CapabilityDisabledError,
  CapabilityUnavailableError,
} from '../../../infrastructure/capability';
import type { JobsPort } from '../../../infrastructure/jobs/jobs.port';
import type { MailPort } from '../../../infrastructure/mail/mail.port';
import { consumerHarness } from '../../../infrastructure/messaging/__tests__/consumer-harness';
import type { ObjectsPort } from '../../../infrastructure/objects/objects.port';
import type { RealtimePort } from '../../../infrastructure/realtime/realtime.port';
import type { SearchPort } from '../../../infrastructure/search/search.port';
import type { WorkflowPort } from '../../../infrastructure/workflow/workflow.port';
import type { NotificationLedgerRepository } from '../../notification/repositories/notification-ledger.repository';
import { NotificationService } from '../../notification/services/notification.service';
import { NotifierService } from '../../notification/services/notifier.service';
import type { NotificationTemplates } from '../../notification/services/notification-templates';
import {
  USER_EVENTS,
  USER_EVENT_SEEN,
  USER_PROFILE_CACHE,
} from '../constants/user.constants';
import { UserStatus } from '../constants/user.enums';
import {
  USER_EFFECTS,
  type UserEffect,
} from '../constants/user-effects.constants';
import { UserProcessor } from '../processors/user.processor';
import type { UserRepository } from '../repositories/user.repository';
import { OnboardingService } from '../../onboarding/services/onboarding.service';
import type { UserService } from '../services/user.service';
import { UserAvatarService } from '../services/user-avatar.service';
import { UserProjectionService } from '../services/user-projection.service';
import { UserSearchService } from '../../user-directory/services/user-search.service';
import type { UserSimilarityService } from '../../user-directory/services/user-similarity.service';
import { PoisonMessageError } from '../../../infrastructure/messaging/messaging.port';
import { deliveryDecision } from '../../../infrastructure/messaging/messaging.delivery';

/**
 * What follows from a user event: the search index, the similarity vectors, the
 * profile cache, the welcome email and the onboarding workflow, each on its own
 * subscription, through the real consumer, projection and services.
 */
describe('UserProcessor', () => {
  let dedup: {
    claimMany: jest.Mock;
    extendMany: jest.Mock;
    releaseMany: jest.Mock;
  };
  let cache: { del: jest.Mock };
  let search: { index: jest.Mock; remove: jest.Mock };
  let vector: { upsert: jest.Mock; remove: jest.Mock };
  let objects: { deletePrefix: jest.Mock };
  let jobs: { enqueue: jest.Mock };
  let workflows: { isAvailable: jest.Mock; start: jest.Mock };
  let users: { findById: jest.Mock };
  let deliver: ReturnType<typeof consumerHarness>['deliver'];

  const created = (userId = 'user-1', tenantId: string | null = 'acme') => ({
    userId,
    tenantId,
    name: 'Ada',
    email: 'ada@example.com',
    age: 36,
  });

  beforeEach(() => {
    dedup = {
      claimMany: jest.fn((keys: string[]) =>
        Promise.resolve(keys.map(() => true)),
      ),
      extendMany: jest.fn((keys: string[]) =>
        Promise.resolve(keys.map(() => true)),
      ),
      releaseMany: jest.fn((keys: string[]) =>
        Promise.resolve(keys.map(() => true)),
      ),
    };
    cache = { del: jest.fn().mockResolvedValue(undefined) };
    search = {
      index: jest.fn().mockResolvedValue(undefined),
      remove: jest.fn().mockResolvedValue(undefined),
    };
    vector = {
      upsert: jest.fn().mockResolvedValue(undefined),
      remove: jest.fn().mockResolvedValue(undefined),
    };
    objects = { deletePrefix: jest.fn().mockResolvedValue(0) };
    jobs = { enqueue: jest.fn().mockResolvedValue({ id: 'job-1' }) };
    workflows = {
      isAvailable: jest.fn().mockReturnValue(true),
      start: jest
        .fn()
        .mockResolvedValue({ workflowId: 'wf', alreadyStarted: false }),
    };
    users = {
      findById: jest.fn((_t: string, id: string) =>
        Promise.resolve({
          _id: id,
          name: 'Ada',
          email: 'ada@example.com',
          age: 36,
          status: UserStatus.ACTIVE,
          loginCount: 0,
        }),
      ),
    };

    const h = consumerHarness(dedup);
    deliver = h.deliver;
    const repo = users as unknown as UserRepository;
    const projection = new UserProjectionService(
      repo,
      new UserSearchService(
        search as unknown as SearchPort,
        {} as UserSimilarityService,
        {} as UserService,
        new TenantContext(),
      ),
      vector as unknown as UserSimilarityService,
      // The real notifier over a mocked queue: the job id and job data
      // below are the contract with the notification worker.
      new NotifierService(
        new NotificationService(
          {} as RealtimePort,
          {} as MailPort,
          jobs as unknown as JobsPort,
          {} as NotificationLedgerRepository,
        ),
        {} as NotificationTemplates,
      ),
      new OnboardingService(
        workflows as unknown as WorkflowPort,
        {
          getOrThrow: () => 30_000,
        } as unknown as ConfigService,
      ),
      cache as unknown as CachePort,
      new UserAvatarService(
        objects as unknown as ObjectsPort,
        {} as UserService,
        new TenantContext(),
      ),
    );
    void h.register(new UserProcessor(h.idempotency, projection));
  });

  /** One delivery to one effect: `data` is the body, the envelope as the adapter builds it. */
  const handleFor = (
    effect: UserEffect,
    data: Record<string, unknown>,
    attrs: Partial<EventEnvelope> = {},
  ) => {
    const tenant =
      'tenantid' in attrs
        ? (attrs.tenantid ?? null)
        : typeof data.tenantId === 'string'
          ? data.tenantId
          : null;
    return deliver(
      data,
      {
        id: 'evt-1',
        type: USER_EVENTS.CREATED,
        subject: typeof data.userId === 'string' ? data.userId : undefined,
        ...(tenant ? { tenantid: tenant } : {}),
        ...attrs,
      },
      tenant,
      USER_EFFECTS[effect],
    );
  };

  /** One delivery to every effect, as the broker makes it; the failures. */
  const handle = async (
    data: Record<string, unknown>,
    attrs: Partial<EventEnvelope> = {},
  ): Promise<Partial<Record<UserEffect, unknown>>> => {
    const failed: Partial<Record<UserEffect, unknown>> = {};
    for (const effect of Object.keys(USER_EFFECTS) as UserEffect[]) {
      await handleFor(effect, data, attrs).catch((err: unknown) => {
        failed[effect] = err;
      });
    }
    return failed;
  };

  it('acks an event that names no user without touching any sink', async () => {
    await expect(
      handle({ name: 'Ada' }, { tenantid: 'acme' }),
    ).resolves.toEqual({});
    expect(dedup.claimMany).not.toHaveBeenCalled();
    expect(search.index).not.toHaveBeenCalled();
  });

  it('reads the event data from the body and id/type/subject from the envelope', async () => {
    await handle(
      { userId: 'user-7', name: 'Ada', email: 'ada@example.com' },
      {
        id: 'evt-7',
        type: USER_EVENTS.CREATED,
        subject: 'user-7',
        tenantid: 'acme',
      },
    );

    expect(dedup.claimMany).toHaveBeenCalledWith(
      [USER_EVENT_SEEN.global('user-search', 'evt-7')],
      30,
      expect.any(String),
    );
    expect(search.index).toHaveBeenCalledWith(
      expect.anything(),
      'users',
      'user-7',
      expect.objectContaining({ name: 'Ada' }),
    );
  });

  it('applies an event under its legacy name as the current type', async () => {
    await handle(created('user-9'), { id: 'evt-9', type: 'user.created' });
    expect(search.index).toHaveBeenCalledTimes(1);
    expect(workflows.start).toHaveBeenCalledTimes(1);

    await handle(
      { userId: 'user-9', tenantId: 'acme' },
      {
        id: 'evt-10',
        type: 'user.deleted',
      },
    );
    expect(search.remove).toHaveBeenCalledWith(
      toTenantId('acme'),
      'users',
      'user-9',
    );
  });

  it('indexes, vectorises, emails and starts the onboarding workflow', async () => {
    await handle(created());

    expect(search.index).toHaveBeenCalledTimes(1);
    expect(vector.upsert).toHaveBeenCalledTimes(1);
    expect(jobs.enqueue).toHaveBeenCalledTimes(1);
    expect(workflows.start).toHaveBeenCalledTimes(1);
    expect(dedup.claimMany).toHaveBeenCalledWith(
      [USER_EVENT_SEEN.global('user-welcome-email', 'evt-1')],
      30,
      expect.any(String),
    );
  });

  it('indexes into the tenant the event carries', async () => {
    await handle(created('user-1', 'acme'));

    expect(search.index).toHaveBeenCalledWith(
      toTenantId('acme'),
      'users',
      'user-1',
      expect.objectContaining({ id: 'user-1' }),
    );
    expect(vector.upsert).toHaveBeenCalledWith(
      toTenantId('acme'),
      'user-1',
      expect.any(Object),
    );
  });

  it('has no fallback tenant: an event without one is rejected, not filed elsewhere', async () => {
    // Poison: dead-lettered at once, never retried into another tenant.
    await expect(
      handleFor('user-search', created('user-1', null)),
    ).rejects.toBeInstanceOf(PoisonMessageError);
    expect(search.index).not.toHaveBeenCalled();
  });

  it('drops an event whose payload names another tenant than its envelope', async () => {
    await handle(created('user-1', 'globex'), { tenantid: 'acme' });
    expect(search.index).not.toHaveBeenCalled();
    expect(jobs.enqueue).not.toHaveBeenCalled();
  });

  it('purges the tenant-scoped profile cache on update', async () => {
    await handle(created('user-1', 'acme'), { type: USER_EVENTS.UPDATED });

    expect(cache.del).toHaveBeenCalledWith(
      USER_PROFILE_CACHE.forTenant(toTenantId('acme'), 'user-1'),
    );
  });

  it('uses a BullMQ-safe deterministic jobId for the welcome email', async () => {
    await handle(created('user-42'));

    const [, queueName, , , opts] = jobs.enqueue.mock.calls[0] as [
      string,
      string,
      string,
      unknown,
      { jobId: string },
    ];
    expect(queueName).toBe('notification');
    // BullMQ rejects ':' in a custom id — it is its own key separator. A colon
    // here makes the handler throw ("Custom Id cannot contain :") on every
    // signup, costing the index, the vector, the email AND the workflow.
    expect(opts.jobId).not.toContain(':');
    expect(opts.jobId).toMatch(/^[A-Za-z0-9_-]+$/);
    // Deterministic, so a redelivery cannot send a second welcome email.
    expect(opts.jobId).toBe('welcome-user-42');
  });

  it('releases the dedup claim and rethrows when an effect fails, so the broker retries', async () => {
    search.index.mockRejectedValue(new Error('search down'));

    await expect(handleFor('user-search', created())).rejects.toThrow(
      'search down',
    );
    expect(dedup.releaseMany).toHaveBeenCalled(); // claim released for the retry
    expect(dedup.extendMany).not.toHaveBeenCalled(); // never committed
  });

  // Reproduces A-061: one subscription ran them all, so while Elasticsearch
  // was down no later user got a welcome email or an onboarding.
  it('holds back only the effect whose store is down', async () => {
    search.index.mockRejectedValue(
      Object.assign(new Error('connect ECONNREFUSED'), {
        code: 'ECONNREFUSED',
      }),
    );

    const failed = await handle(created());

    expect(Object.keys(failed)).toEqual(['user-search']);
    // An outage is waited out, without spending a redelivery.
    expect(deliveryDecision(failed['user-search'])).toBe('defer');
    expect(vector.upsert).toHaveBeenCalledTimes(1);
    expect(jobs.enqueue).toHaveBeenCalledTimes(1);
    expect(workflows.start).toHaveBeenCalledTimes(1);
  });

  it('retries a bug in an effect within the budget', async () => {
    search.index.mockRejectedValueOnce(new Error('mapping conflict'));
    const failed = await handle(created());
    expect(deliveryDecision(failed['user-search'])).toBe('retry');
  });

  it('gives every effect a subscription of its own', () => {
    const names = Object.values(USER_EFFECTS);
    expect(new Set(names).size).toBe(names.length);
  });

  it('skips an event whose id was already claimed', async () => {
    dedup.claimMany.mockResolvedValue([false]); // claim lost

    await handle(created());

    expect(search.index).not.toHaveBeenCalled();
    expect(jobs.enqueue).not.toHaveBeenCalled();
  });

  // Reproduces #26: the onboarding start ran after the sinks and its
  // failure was swallowed, so the event was acked and the start never ran.
  it('retries the event without spending a redelivery while the workflow engine is unreachable', async () => {
    workflows.start.mockRejectedValueOnce(
      new CapabilityUnavailableError('workflow'),
    );
    const failed = await handle(created());
    expect(Object.keys(failed)).toEqual(['user-onboarding']);
    expect(deliveryDecision(failed['user-onboarding'])).toBe('defer');
  });

  it('an update redelivered after the delete purges instead of resurrecting', async () => {
    users.findById.mockResolvedValue(null);

    await handle(created('user-1', 'acme'), { type: USER_EVENTS.UPDATED });

    expect(search.index).not.toHaveBeenCalled();
    expect(vector.upsert).not.toHaveBeenCalled();
    expect(search.remove).toHaveBeenCalledWith(
      toTenantId('acme'),
      'users',
      'user-1',
    );
    expect(vector.remove).toHaveBeenCalled();
  });

  it('a created event for a user already deleted sends no welcome', async () => {
    users.findById.mockResolvedValue(null);
    await handle(created());
    expect(jobs.enqueue).not.toHaveBeenCalled();
    expect(workflows.start).not.toHaveBeenCalled();
    expect(search.remove).toHaveBeenCalled();
  });

  // Reproduces A-165: the uploaded pictures were never deleted.
  it("deletes an erased user's pictures, and only then", async () => {
    await handle(created('user-1', 'acme'), { type: USER_EVENTS.DELETED });
    expect(objects.deletePrefix).not.toHaveBeenCalled();

    const failed = await handle(
      { userId: 'user-1', tenantId: 'acme' },
      { id: 'evt-2', type: USER_EVENTS.ERASED },
    );

    expect(failed).toEqual({});
    expect(objects.deletePrefix.mock.calls).toEqual([
      ['acme', 'avatars/user-1/'],
    ]);
    // A read model restored from a backup is emptied again.
    expect(search.index).not.toHaveBeenCalled();
    expect(search.remove).toHaveBeenLastCalledWith('acme', 'users', 'user-1');
  });

  it('projects the current user, not a stale event payload', async () => {
    users.findById.mockResolvedValue({
      _id: 'user-1',
      name: 'Ada Newer',
      email: 'new@example.com',
      age: 37,
      status: UserStatus.INACTIVE,
      loginCount: 3,
    });

    await handle(created('user-1', 'acme'), { type: USER_EVENTS.UPDATED });

    expect(search.index).toHaveBeenCalledWith(
      toTenantId('acme'),
      'users',
      'user-1',
      expect.objectContaining({
        name: 'Ada Newer',
        email: 'new@example.com',
        status: UserStatus.INACTIVE,
      }),
    );
  });

  // Reproduces the gap: the job carried the address and the rendered HTML,
  // which sat in Redis and, after failed retries, in the dead-letter queue.
  it('queues the welcome email with the tenant and user only', async () => {
    users.findById.mockResolvedValue({
      _id: 'user-1',
      name: 'Ada',
      email: 'ada@example.com',
      status: UserStatus.ACTIVE,
    });

    await handle(created());

    const [, , , data] = jobs.enqueue.mock.calls[0] as [
      string,
      string,
      string,
      object,
    ];
    expect(data).toEqual({
      tenantId: expect.any(String) as unknown,
      userId: 'user-1',
      channel: 'email',
      template: 'welcome',
      dedupKey: 'welcome-user-1',
    });
    expect(JSON.stringify(data)).not.toMatch(/ada@example\.com|Ada/);
  });

  it('has nothing to do for a capability that is switched off', async () => {
    search.index.mockRejectedValue(new CapabilityDisabledError('search'));
    workflows.start.mockRejectedValue(
      new CapabilityDisabledError('workflow', 'start'),
    );
    await expect(handle(created())).resolves.toEqual({});
  });
});
