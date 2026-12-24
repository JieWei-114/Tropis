import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { CqrsModule } from '@nestjs/cqrs';
import { CacheModule } from '../../infrastructure/cache/cache.module';
import { DedupModule } from '../../infrastructure/dedup/dedup.module';
import { DocumentsModule } from '../../infrastructure/documents/documents.module';
import { OutboxModule } from '../../infrastructure/outbox/outbox.module';
import { FlagsModule } from '../../infrastructure/flags/flags.module';
import { RateLimitModule } from '../../infrastructure/ratelimit/ratelimit.module';
import { RealtimeModule } from '../../infrastructure/realtime/realtime.module';
import { MEMBER_DIRECTORY } from '../../kernel/auth/member-directory.port';
import { IdentityModule } from '../identity/identity.module';
import { TenantDirectoryModule } from '../tenant/tenant-directory.module';
import { UserDataKeysModule } from '../../infrastructure/crypto/data-keys.module';
import { User, UserSchema } from './schemas/user.schema';
import {
  UserLookupKey,
  UserLookupKeySchema,
} from './schemas/user-lookup-key.schema';
import { PersonalDataCipher } from './repositories/personal-data.cipher';
import { UserLookupKeysRepository } from './repositories/user-lookup-keys.repository';
import { UserService } from './services/user.service';
import { UserErasureService } from './services/user-erasure.service';
import { UserRepository } from './repositories/user.repository';
import { UserEventHandlers } from './events/user-event.handlers';
import { SignupPolicyService } from './services/signup-policy.service';
import { CreateUserHandler } from './commands/create-user.command';
import { UpdateUserHandler } from './commands/update-user.command';
import { DeleteUserHandler } from './commands/delete-user.command';
import { UpdateRolesHandler } from './commands/update-roles.command';
import { GetUserHandler } from './queries/get-user.query';
import { ListUsersPageHandler } from './queries/list-users.query';

const CommandHandlers = [
  CreateUserHandler,
  UpdateUserHandler,
  DeleteUserHandler,
  UpdateRolesHandler,
];
const QueryHandlers = [GetUserHandler, ListUsersPageHandler];

/**
 * Users without any transport: services, CQRS handlers and storage. The
 * endpoints are UserApiModule (public), UserAdminModule (admin) and
 * UserInternalModule (internal); the
 * event consumer is UserWorkerModule; search and similarity are
 * UserDirectoryModule, the onboarding follow-up OnboardingModule.
 */
@Module({
  imports: [
    CqrsModule,
    DocumentsModule.forRoot(),
    OutboxModule.forRoot(),
    CacheModule.forRoot(),
    DedupModule.forRoot(),
    FlagsModule.forRoot(),
    RateLimitModule.forRoot(),
    RealtimeModule.forRoot(),
    IdentityModule,
    TenantDirectoryModule,
    UserDataKeysModule.forRoot(),
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: UserLookupKey.name, schema: UserLookupKeySchema },
    ]),
  ],
  providers: [
    UserService,
    { provide: MEMBER_DIRECTORY, useExisting: UserService },
    SignupPolicyService,
    UserErasureService,
    PersonalDataCipher,
    UserLookupKeysRepository,
    UserRepository,
    UserEventHandlers,
    ...CommandHandlers,
    ...QueryHandlers,
  ],
  // UserService is what other units use; auth sees it as MEMBER_DIRECTORY. The repository is exported for
  // this unit's own api and worker modules (the projection, retention);
  // another unit cannot name it (no-cross-unit-repositories-or-schemas).
  exports: [UserService, UserErasureService, MEMBER_DIRECTORY, UserRepository],
})
export class UserModule {}
