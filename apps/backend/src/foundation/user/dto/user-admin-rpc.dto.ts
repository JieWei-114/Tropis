import {
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { TENANT_ROLES, type UserRole } from '../constants/user.enums';
import { ID_MAX, UserIdRequest } from './user-rpc.dto';

/**
 * Request rules of tropis.user.admin.v1.UserAdminService; creating and
 * updating share theirs with the public service (user-rpc.dto.ts).
 */

/** Page sizes are clamped by the handlers; this only rejects nonsense. */
class PageSizeRequest {
  @IsInt()
  @Min(0)
  @Max(2_147_483_647)
  pageSize!: number;
}

export class ListUsersRpcDto extends PageSizeRequest {
  @IsString()
  @MaxLength(512)
  pageToken!: string;
}

export class SearchUsersRpcDto extends PageSizeRequest {
  @IsString()
  @MaxLength(200)
  query!: string;
}

export class ListSimilarUsersRpcDto extends PageSizeRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(ID_MAX)
  userId!: string;
}

export class WatchOnboardingRpcDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(ID_MAX)
  userId!: string;
}

export class SetUserRolesRpcDto extends UserIdRequest {
  // `operator` is not among them: it reaches past the tenant.
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn(TENANT_ROLES, { each: true })
  roles!: UserRole[];
}
