import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { AppError } from '../../../kernel/errors';
import type { TenantId } from '../../../kernel/keyspace';
import { TenantContext } from '../../../kernel/tenant/tenant.context';
import {
  OBJECTS,
  type ObjectsPort,
} from '../../../infrastructure/objects/objects.port';
import { CapabilityDisabledError } from '../../../infrastructure/capability';
import { UserService } from './user.service';

export interface AvatarFile {
  buffer: Buffer;
  originalname: string;
  size: number;
  mimetype: string;
}

export interface AvatarUrl {
  url: string;
  objectName: string;
}

export interface NoAvatar {
  url: null;
  objectName: null;
}

/** Lifetime of a presigned avatar URL. */
const AVATAR_URL_TTL_SECONDS = 3600;

interface ImageType {
  contentType: string;
  ext: string;
}

/**
 * The image types an avatar may have, recognised by their leading bytes.
 * SVG is deliberately absent: it is a document that can carry script.
 */
function detectImage(buf: Buffer): ImageType | undefined {
  const starts = (sig: readonly number[], at = 0) =>
    buf.length >= at + sig.length && sig.every((b, i) => buf[at + i] === b);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { contentType: 'image/png', ext: 'png' };
  }
  if (starts([0xff, 0xd8, 0xff])) {
    return { contentType: 'image/jpeg', ext: 'jpg' };
  }
  if (
    starts([0x47, 0x49, 0x46, 0x38]) &&
    (buf[4] === 0x37 || buf[4] === 0x39)
  ) {
    return { contentType: 'image/gif', ext: 'gif' };
  }
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) {
    return { contentType: 'image/webp', ext: 'webp' };
  }
  return undefined;
}

/** Object key prefix of a user's avatars, inside the tenant's object space. */
const avatarPrefix = (userId: string) => `avatars/${userId}/`;

/** Served as a download when opened directly, never rendered as a page. */
const AVATAR_DISPOSITION = 'attachment; filename="avatar"';

/** User avatars in the objects capability. Who may act on whose: policy/authz.rego. */
@Injectable()
export class UserAvatarService {
  constructor(
    @Inject(OBJECTS) private readonly objects: ObjectsPort,
    private readonly users: UserService,
    private readonly tenantCtx: TenantContext,
  ) {}

  /** Stores the image under a server-generated key; returns a presigned URL. */
  async upload(
    userId: string,
    file: AvatarFile | undefined,
  ): Promise<AvatarUrl> {
    // A member of the caller's tenant, else USER_NOT_FOUND: an admin acts on
    // their own tenant only.
    await this.users.findById(userId);
    if (!file) {
      throw AppError.validation([
        { field: 'file', description: 'No file provided' },
      ]);
    }
    // The type comes from the bytes, never from the client's mimetype or
    // file name, so markup labelled as an image is refused.
    const image = detectImage(file.buffer);
    if (!image) {
      throw AppError.validation([
        {
          field: 'file',
          description: 'The file must be a PNG, JPEG, GIF or WebP image',
        },
      ]);
    }
    // Fully server-generated key: no user-supplied path segment.
    const objectName = `${avatarPrefix(userId)}${randomUUID()}.${image.ext}`;
    const tenant = this.tenantCtx.tenant;
    await this.objects.put(
      tenant,
      objectName,
      file.buffer,
      file.buffer.length,
      image.contentType,
    );
    return this.sign(objectName);
  }

  /** Removes every picture the user ever uploaded, when their data is erased. */
  async removeAll(tenantId: TenantId, userId: string): Promise<void> {
    await this.objects.deletePrefix(tenantId, avatarPrefix(userId));
  }

  /**
   * A fresh presigned URL for an avatar of this user: the one named, or the
   * latest. Without any picture both fields are null, which is an answer and
   * not an error.
   */
  async url(
    userId: string,
    objectName: string | undefined,
  ): Promise<AvatarUrl | NoAvatar> {
    await this.users.findById(userId);
    if (objectName === undefined) {
      const newest = await this.newest(userId);
      return newest ? this.sign(newest) : { url: null, objectName: null };
    }
    // A repeated or nested query param reaches here as an array or an object.
    if (typeof objectName !== 'string' || !objectName) {
      throw AppError.validation([
        { field: 'key', description: 'At most one ?key= query param' },
      ]);
    }
    if (
      !objectName.startsWith(avatarPrefix(userId)) ||
      objectName.includes('..')
    ) {
      throw AppError.validation([
        { field: 'key', description: 'Invalid object key' },
      ]);
    }
    return this.sign(objectName);
  }

  /** Without a store for pictures nobody has one. */
  private async newest(userId: string): Promise<string | null> {
    try {
      return await this.objects.newest(
        this.tenantCtx.tenant,
        avatarPrefix(userId),
      );
    } catch (err) {
      if (err instanceof CapabilityDisabledError) return null;
      throw err;
    }
  }

  private async sign(objectName: string): Promise<AvatarUrl> {
    const url = await this.objects.presignedGet(
      this.tenantCtx.tenant,
      objectName,
      AVATAR_URL_TTL_SECONDS,
      { contentDisposition: AVATAR_DISPOSITION },
    );
    return { url, objectName };
  }
}
