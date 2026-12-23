import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { TENANT_STATUSES } from '../../../kernel/tenant/tenant-directory.port';
import { ProtoOptional } from '../../../transport/rpc/rpc-validate.decorator';

/** Request rules of tropis.tenant.admin.v1.TenantAdminService. */

const NAME_MAX = 100;

class TenantIdRequest {
  @IsString()
  @Matches(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/, {
    message: 'id must be 1-128 letters, digits, "_", "." or "-"',
  })
  id!: string;
}

export class ListTenantsRpcDto {
  @IsInt()
  @Min(0)
  @Max(2_147_483_647)
  pageSize!: number;

  @IsString()
  @MaxLength(512)
  pageToken!: string;
}

export class CreateTenantRpcDto extends TenantIdRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(NAME_MAX)
  name!: string;
}

export class UpdateTenantRpcDto extends TenantIdRequest {
  @IsString()
  @MaxLength(NAME_MAX)
  name!: string;

  @ProtoOptional()
  @IsIn(TENANT_STATUSES)
  status!: string;
}
