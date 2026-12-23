import {
  Controller,
  Post,
  Param,
  Query,
  UploadedFile,
  UseInterceptors,
  Get,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiTags,
  ApiConsumes,
  ApiOperation,
  ApiBearerAuth,
} from '@nestjs/swagger';
import { Audited } from '../../../common/audit/audited.decorator';
import { Authorize } from '../../../transport/http/authz/authorize.decorator';
import { AppError } from '../../../kernel/errors';
import { AVATAR_RESOURCE } from '../constants/user.constants';
import {
  UserAvatarService,
  type AvatarFile,
  type AvatarUrl,
} from '../services/user-avatar.service';

/** Largest avatar upload accepted. */
const AVATAR_MAX_BYTES = 5 * 1024 * 1024;

/** Client-declared types worth reading; anything else is refused unread. */
const AVATAR_CLAIMED_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'application/octet-stream',
]);

/**
 * REST endpoints for what RPC cannot carry: multipart avatar uploads.
 * One's own, or anyone's in the tenant for an admin.
 */
@ApiTags('users')
@ApiBearerAuth()
@Controller('users')
export class UserController {
  constructor(private readonly avatars: UserAvatarService) {}

  /** POST /api/users/:id/avatar — uploads a profile picture; returns a URL valid for 1 hour. */
  @Post(':id/avatar')
  @Authorize(AVATAR_RESOURCE, 'update', { field: 'id' })
  @Audited('user.avatar.upload')
  @ApiOperation({ summary: 'Upload user avatar (multipart/form-data)' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: AVATAR_MAX_BYTES },
      // The content type is decided from the bytes (UserAvatarService);
      // the client's mimetype is only a first filter.
      fileFilter: (_, file, cb) => {
        if (!AVATAR_CLAIMED_TYPES.has(file.mimetype)) {
          return cb(
            AppError.validation([
              {
                field: 'file',
                description: 'The file must be a PNG, JPEG, GIF or WebP image',
              },
            ]),
            false,
          );
        }
        cb(null, true);
      },
    }),
  )
  uploadAvatar(
    @Param('id') userId: string,
    @UploadedFile() file: AvatarFile,
  ): Promise<AvatarUrl> {
    return this.avatars.upload(userId, file);
  }

  /** GET /api/users/:id/avatar-url?key=avatars/<userId>/<file> — a fresh presigned URL. */
  @Get(':id/avatar-url')
  @Authorize(AVATAR_RESOURCE, 'read', { field: 'id' })
  @ApiOperation({
    summary: 'Get a fresh pre-signed URL for an existing avatar',
  })
  getAvatarUrl(
    @Param('id') userId: string,
    @Query('key') objectName: string,
  ): Promise<AvatarUrl> {
    return this.avatars.url(userId, objectName);
  }
}
