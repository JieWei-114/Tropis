import {
  ArrayMaxSize,
  ArrayMinSize,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { API_KEY_SCOPES } from '../../../kernel/auth/api-key-directory.port';
import {
  API_KEY_EXPIRY_DAYS_MAX,
  API_KEY_NAME_MAX,
  API_KEY_OVERLAP_HOURS_MAX,
  API_KEY_REQUESTS_PER_MINUTE_MAX,
} from '../constants/api-key.constants';

/** Request rules of tropis.apikey.admin.v1.ApiKeyAdminService. */
class ApiKeyIdRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  id!: string;
}

export class CreateApiKeyRpcDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(API_KEY_NAME_MAX)
  @Matches(/^[^<>\p{Cc}]+$/u, {
    message: 'name must not contain markup or control characters',
  })
  name!: string;

  @ArrayMinSize(1)
  @ArrayMaxSize(API_KEY_SCOPES.length)
  @IsIn(API_KEY_SCOPES, { each: true })
  scopes!: string[];

  @IsInt()
  @Min(0)
  @Max(API_KEY_EXPIRY_DAYS_MAX)
  expiresInDays!: number;

  @IsInt()
  @Min(0)
  @Max(API_KEY_REQUESTS_PER_MINUTE_MAX)
  requestsPerMinute!: number;
}

export class RotateApiKeyRpcDto extends ApiKeyIdRequest {
  @IsInt()
  @Min(0)
  @Max(API_KEY_OVERLAP_HOURS_MAX)
  overlapHours!: number;
}

export class RevokeApiKeyRpcDto extends ApiKeyIdRequest {}
