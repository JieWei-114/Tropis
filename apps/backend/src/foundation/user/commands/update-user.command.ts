import { ICommand, CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { Inject } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  DOCUMENTS,
  type DocumentsPort,
} from '../../../infrastructure/documents/documents.port';
import { CredentialsService } from '../../identity/services/credentials.service';
import { forgetProfile } from './forget-profile';
import { UserRepository } from '../repositories/user.repository';
import { UserTransformer } from '../transformers/user.transformer';
import { IUserResponse } from '../interfaces/user.interface';
import { AppError } from '../../../kernel/errors';
import {
  USER_ERROR_CODES,
  USER_EVENTS,
  USER_TOPIC,
} from '../constants/user.constants';
import { UserUpdatedEvent } from '../events/user.events';
import { OutboxService } from '../../../infrastructure/outbox/outbox.service';
import {
  CACHE,
  type CachePort,
} from '../../../infrastructure/cache/cache.port';
import { UserRole, UserStatus } from '../constants/user.enums';
import type { UserDocument } from '../schemas/user.schema';
import { TenantContext } from '../../../kernel/tenant/tenant.context';

export class UpdateUserCommand implements ICommand {
  constructor(
    public readonly id: string,
    public readonly patch: {
      name?: string;
      email?: string;
      password?: string;
      age?: number;
      status?: UserStatus;
    },
  ) {}
}

@CommandHandler(UpdateUserCommand)
export class UpdateUserHandler implements ICommandHandler<
  UpdateUserCommand,
  IUserResponse
> {
  constructor(
    private readonly userRepo: UserRepository,
    private readonly outboxService: OutboxService,
    private readonly eventEmitter: EventEmitter2,
    @Inject(CACHE) private readonly cache: CachePort,
    @Inject(DOCUMENTS) private readonly documents: DocumentsPort,
    private readonly tenantCtx: TenantContext,
    private readonly credentials: CredentialsService,
  ) {}

  async execute(cmd: UpdateUserCommand): Promise<IUserResponse> {
    const { password, ...profile } = cmd.patch;
    const newPassword = password
      ? await this.credentials.prepare(password)
      : undefined;

    const tenant = this.tenantCtx.tenant;
    let user: UserDocument | null = null;

    await this.documents.withTransaction(async (tx) => {
      const current = await this.userRepo.findById(tenant, cmd.id, tx);
      if (!current) throw new AppError(USER_ERROR_CODES.NOT_FOUND);

      const statusChanges =
        cmd.patch.status !== undefined && cmd.patch.status !== current.status;
      const emailChanges =
        cmd.patch.email !== undefined &&
        cmd.patch.email.toLowerCase() !== current.email;
      // The unique index settles a race of two; it cannot see that a record
      // still readable and an encrypted one hold the same address.
      if (
        emailChanges &&
        (await this.userRepo.findByEmail(tenant, cmd.patch.email!))
      ) {
        throw new AppError(USER_ERROR_CODES.ALREADY_EXISTS);
      }
      if (
        statusChanges &&
        cmd.patch.status !== UserStatus.ACTIVE &&
        (current.roles ?? []).includes(UserRole.ADMIN) &&
        (await this.userRepo.touchOtherAdmins(tenant, cmd.id, tx)) === 0
      ) {
        throw new AppError(USER_ERROR_CODES.LAST_ADMIN, {
          detail: 'Cannot deactivate the last admin of this tenant',
        });
      }

      user = await this.userRepo.update(tenant, cmd.id, profile, tx, {
        endSessions: !!newPassword || emailChanges || statusChanges,
      });
      if (!user) throw new AppError(USER_ERROR_CODES.NOT_FOUND);
      if (newPassword) {
        await this.credentials.setPassword(tenant, cmd.id, newPassword, tx);
      }

      // Who changed, and what is not personal: a consumer that needs the
      // profile reads it, so no copy of it stays behind in the broker.
      await this.outboxService.write(
        {
          topic: USER_TOPIC,
          aggregateId: cmd.id,
          type: USER_EVENTS.UPDATED,
          tenantId: tenant,
          data: {
            userId: cmd.id,
            tenantId: tenant,
            loginCount: user.loginCount,
            roles: user.roles ?? [],
            status: user.status,
          },
        },
        tx,
      );
    });

    const updatedUser = user!;

    await forgetProfile(this.cache, tenant, cmd.id);

    this.eventEmitter.emit(
      UserUpdatedEvent.EVENT,
      new UserUpdatedEvent(
        tenant,
        cmd.id,
        updatedUser.name,
        updatedUser.email,
        updatedUser.age,
        updatedUser.loginCount,
      ),
    );

    return UserTransformer.toResponse(updatedUser);
  }
}
