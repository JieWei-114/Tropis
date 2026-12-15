import { ICommand, CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { Inject } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  DOCUMENTS,
  type DocumentsPort,
} from '../../../infrastructure/documents/documents.port';
import { UserRepository } from '../repositories/user.repository';
import { UserTransformer } from '../transformers/user.transformer';
import { IUserResponse } from '../interfaces/user.interface';
import {
  PASSWORD_MIN_LENGTH,
  USER_ERROR_CODES,
  USER_EVENTS,
  USER_TOPIC,
} from '../constants/user.constants';
import { UserCreatedEvent } from '../events/user.events';
import { UserEventStoreService } from '../event-store/user-event-store.service';
import { AppError } from '../../../common/errors';
import { OutboxService } from '../../../infrastructure/outbox/outbox.service';
import { createLogger } from '../../../common/observability/logger';
import { TenantContext } from '../../../common/tenant/tenant.context';
import type { TenantId } from '../../../common/keyspace';

const BCRYPT_SALT = 12;

/** Identity at an OAuth provider, for accounts that have no password. */
export interface ProviderIdentity {
  provider: string;
  providerId: string;
}

export class CreateUserCommand implements ICommand {
  constructor(
    public readonly name: string,
    public readonly email: string,
    public readonly password: string,
    public readonly age?: number,
    public readonly idempotencyKey?: string,
    public readonly identity?: ProviderIdentity,
    /**
     * Who asks: `user:<id>` for an authenticated caller, `ip:<address>` for
     * an anonymous one. Idempotency keys are scoped to it, so one caller can
     * never receive another's user.
     */
    public readonly requester = 'anonymous',
  ) {}
}

@CommandHandler(CreateUserCommand)
export class CreateUserHandler implements ICommandHandler<
  CreateUserCommand,
  IUserResponse
> {
  constructor(
    private readonly userRepo: UserRepository,
    private readonly eventStore: UserEventStoreService,
    private readonly outboxService: OutboxService,
    private readonly eventEmitter: EventEmitter2,
    @Inject(DOCUMENTS) private readonly documents: DocumentsPort,
    private readonly tenantCtx: TenantContext,
  ) {}

  private readonly logger = createLogger('user');

  /**
   * Idempotency lives with the data: the key and its requester are stored on
   * the user in the create's transaction, under a unique index. A repeat of
   * a request that succeeded gets that user back (as it is now); a request
   * and its retry racing each other both end with the one user, the loser
   * through its E11000. Nothing depends on a cache write after the commit.
   */
  async execute(cmd: CreateUserCommand): Promise<IUserResponse> {
    // Resolved once: the uniqueness pre-check, the insert and the idempotency
    // key must all agree on the tenant.
    const tenant = this.tenantCtx.tenant;
    const repeat = await this.priorCreate(cmd, tenant);
    if (repeat) return repeat;
    try {
      return await this.createUser(cmd, tenant);
    } catch (err) {
      // Lost the race to the same request's other attempt: answer with
      // what that attempt created.
      const raced = isDuplicateKey(err)
        ? await this.priorCreate(cmd, tenant)
        : undefined;
      if (raced) return raced;
      throw err;
    }
  }

  /** The user an earlier attempt of this request created, if any. */
  private async priorCreate(
    cmd: CreateUserCommand,
    tenantId: TenantId,
  ): Promise<IUserResponse | undefined> {
    if (!cmd.idempotencyKey) return undefined;
    const user = await this.userRepo.findByIdempotencyKey(
      tenantId,
      cmd.requester,
      cmd.idempotencyKey,
    );
    if (!user) return undefined;
    this.logger.info(
      'create-repeated',
      'Repeated create request answered with the user it created',
      { tenantId, 'user.id': user._id.toString() },
    );
    return UserTransformer.toResponse(user);
  }

  private async createUser(
    cmd: CreateUserCommand,
    tenantId: TenantId,
  ): Promise<IUserResponse> {
    if (
      !cmd.identity &&
      (!cmd.password || cmd.password.length < PASSWORD_MIN_LENGTH)
    ) {
      throw AppError.validation([
        {
          field: 'password',
          description: `Password must be at least ${PASSWORD_MIN_LENGTH} characters`,
        },
      ]);
    }

    const existing = await this.userRepo.findByEmail(tenantId, cmd.email);
    if (existing) throw new AppError(USER_ERROR_CODES.ALREADY_EXISTS);

    const passwordHash = cmd.identity
      ? ''
      : await bcrypt.hash(cmd.password, BCRYPT_SALT);

    // Atomic transaction: user write + event-store append + outbox write all commit or all roll back.
    // The outbox relay then publishes to Pulsar independently — guaranteed at-least-once delivery.
    let user: Awaited<ReturnType<typeof this.userRepo.create>>;

    try {
      await this.documents.withTransaction(async (tx) => {
        // Roles are never assigned here: this path is reachable without
        // authentication (self-service registration), so granting a role from
        // request data would be a privilege-escalation hole. New users get the
        // schema default (member); admins grant more through the admin-only
        // roles endpoint or `scripts/promote-admin.ts`.
        user = await this.userRepo.create(
          tenantId,
          {
            name: cmd.name,
            email: cmd.email,
            passwordHash,
            age: cmd.age,
            ...cmd.identity,
            ...(cmd.idempotencyKey
              ? {
                  idempotencyKey: cmd.idempotencyKey,
                  idempotencyRequester: cmd.requester,
                }
              : {}),
          },
          tx,
        );
        const userId = user._id.toString();

        await this.eventStore.append(
          tenantId,
          userId,
          'UserCreated',
          {
            name: cmd.name,
            email: cmd.email,
            age: cmd.age,
          },
          tx,
        );

        await this.outboxService.write(
          {
            topic: USER_TOPIC,
            aggregateId: userId,
            type: USER_EVENTS.CREATED,
            tenantId,
            data: {
              userId,
              tenantId,
              name: cmd.name,
              email: cmd.email,
            },
          },
          tx,
        );
      });
    } catch (err) {
      // The pre-check above is not atomic: two concurrent creates with the same
      // email both pass it and one loses the unique-index race. Report the
      // intended conflict instead of leaking a raw driver error as a 500.
      if (isDuplicateKey(err)) {
        throw new AppError(USER_ERROR_CODES.ALREADY_EXISTS, { cause: err });
      }
      throw err;
    }

    const userId = user!._id.toString();
    this.eventEmitter.emit(
      UserCreatedEvent.EVENT,
      new UserCreatedEvent(tenantId, userId, user!.name, user!.email),
    );

    return UserTransformer.toResponse(user!);
  }
}

/**
 * A conflict another attempt of the same request may have caused: the
 * email pre-check finding its user, or a unique-index violation.
 */
function isDuplicateKey(err: unknown): boolean {
  if ((err as { code?: unknown }).code === 11000) return true;
  return (
    err instanceof AppError && err.code === USER_ERROR_CODES.ALREADY_EXISTS
  );
}
