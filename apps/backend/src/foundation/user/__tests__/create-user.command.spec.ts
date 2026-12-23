import { testCredentials } from '../../identity/__tests__/test-credentials';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { DocumentsPort } from '../../../infrastructure/documents/documents.port';
import { toTenantId } from '../../../kernel/keyspace';
import type { TenantContext } from '../../../kernel/tenant/tenant.context';
import { AppError } from '../../../kernel/errors';
import type { OutboxService } from '../../../infrastructure/outbox/outbox.service';
import {
  CreateUserCommand,
  CreateUserHandler,
} from '../commands/create-user.command';
import { USER_EVENTS, USER_TOPIC } from '../constants/user.constants';
import type { UserRepository } from '../repositories/user.repository';

describe('CreateUserHandler idempotency', () => {
  let tenant = 'acme';
  let repo: {
    findByEmail: jest.Mock;
    create: jest.Mock;
    findByIdempotencyKey: jest.Mock;
  };
  let users: Array<Record<string, unknown>>;
  let outbox: { write: jest.Mock };
  let credentials: ReturnType<typeof testCredentials>;
  let handler: CreateUserHandler;

  const command = (key?: string, requester = 'ip:203.0.113.9') =>
    new CreateUserCommand(
      'Ada',
      'ada@example.com',
      'password-1',
      36,
      key,
      undefined,
      requester,
    );

  beforeEach(() => {
    tenant = 'acme';
    let seq = 0;
    users = [];
    // A store with the unique idempotency index: (tenant, requester, key).
    repo = {
      findByEmail: jest.fn().mockResolvedValue(null),
      findByIdempotencyKey: jest.fn(
        (t: string, requester: string, key: string) =>
          Promise.resolve(
            users.find(
              (u) =>
                u.tenantId === t &&
                u.idempotencyRequester === requester &&
                u.idempotencyKey === key,
            ) ?? null,
          ),
      ),
      create: jest.fn((t: string, data: Record<string, unknown>) => {
        if (
          data.idempotencyKey &&
          users.some(
            (u) =>
              u.tenantId === t &&
              u.idempotencyRequester === data.idempotencyRequester &&
              u.idempotencyKey === data.idempotencyKey,
          )
        ) {
          return Promise.reject(
            Object.assign(new Error('E11000'), { code: 11000 }),
          );
        }
        const id = `user-${++seq}`;
        const user = {
          ...data,
          tenantId: t,
          _id: { toString: () => id },
          status: 'active',
          roles: [],
          loginCount: 0,
        };
        users.push(user);
        return Promise.resolve(user);
      }),
    };
    credentials = testCredentials();
    outbox = { write: jest.fn().mockResolvedValue(undefined) };
    const documents = {
      withTransaction: (fn: (tx: unknown) => Promise<unknown>) => fn({}),
    };
    handler = new CreateUserHandler(
      repo as unknown as UserRepository,
      outbox as unknown as OutboxService,
      { emit: jest.fn() } as unknown as EventEmitter2,
      documents as unknown as DocumentsPort,
      {
        get tenantId() {
          return tenant;
        },
        get tenant() {
          return toTenantId(tenant);
        },
      } as unknown as TenantContext,
      credentials.service,
    );
  });

  it('returns the user it created for a repeat of the same key', async () => {
    const first = await handler.execute(command('key-1'));
    const repeat = await handler.execute(command('key-1'));

    expect(repeat).toEqual(first);
    expect(repo.create).toHaveBeenCalledTimes(1);
  });

  it('stores the password with identity and none of it on the user', async () => {
    const { id } = await handler.execute(command());
    await expect(
      credentials.service.verifyPassword(toTenantId('acme'), id, 'password-1'),
    ).resolves.toBe(true);
    expect(JSON.stringify(repo.create.mock.calls)).not.toMatch(
      /password|argon/,
    );
  });

  it('refuses a short password before anything is written', async () => {
    await expect(
      handler.execute(new CreateUserCommand('Ada', 'ada@example.com', 'short')),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('keeps idempotency keys apart per tenant', async () => {
    await handler.execute(command('key-1'));
    tenant = 'globex';
    await handler.execute(command('key-1'));
    expect(repo.create).toHaveBeenCalledTimes(2);
  });

  // Reproduces the gap: the key was scoped to the tenant only, so another
  // caller who guessed or saw a key received the first caller's response.
  it('keeps idempotency keys apart per caller', async () => {
    const first = await handler.execute(command('key-1', 'user:admin-1'));
    const other = await handler.execute(command('key-1', 'ip:198.51.100.7'));
    expect(repo.create).toHaveBeenCalledTimes(2);
    expect(other.id).not.toBe(first.id);
  });

  // Reproduces #25: the response was stored in a cache after the commit,
  // fire-and-forget; when that store failed, a retry got ALREADY_EXISTS.
  it('answers a retry with the user even though nothing was cached', async () => {
    const first = await handler.execute(command('key-1'));
    repo.findByEmail.mockResolvedValue({ _id: first.id });
    await expect(handler.execute(command('key-1'))).resolves.toEqual(first);
  });

  it('resolves a request racing its own retry to the one user', async () => {
    const first = await handler.execute(command('key-1'));
    // The retry checked for a prior create before the first committed.
    repo.findByIdempotencyKey.mockResolvedValueOnce(null);
    await expect(handler.execute(command('key-1'))).resolves.toEqual(first);
    expect(users).toHaveLength(1);
  });

  it('stores the key and its requester with the user', async () => {
    await handler.execute(command('key-1'));
    expect(repo.create).toHaveBeenCalledWith(
      'acme',
      expect.objectContaining({
        idempotencyKey: 'key-1',
        idempotencyRequester: 'ip:203.0.113.9',
      }),
      expect.anything(),
    );
  });

  it('still reports a different request with a taken email as a conflict', async () => {
    repo.findByEmail.mockResolvedValueOnce({ _id: 'existing' });
    await expect(handler.execute(command('key-2'))).rejects.toBeInstanceOf(
      AppError,
    );
  });

  it('writes the tenant into the outbox event payload', async () => {
    await handler.execute(command());

    expect(outbox.write).toHaveBeenCalledWith(
      expect.objectContaining({
        topic: USER_TOPIC,
        aggregateId: 'user-1',
        type: USER_EVENTS.CREATED,
        tenantId: 'acme',
        data: expect.objectContaining({
          userId: 'user-1',
          tenantId: 'acme',
        }) as unknown,
      }),
      expect.anything(),
    );
  });

  it('emits the event under its current name only', async () => {
    await handler.execute(command());

    const types = outbox.write.mock.calls.map(
      ([event]: Parameters<OutboxService['write']>) => event.type,
    );
    expect(types).toEqual(['identity.user.created']);
  });
});
