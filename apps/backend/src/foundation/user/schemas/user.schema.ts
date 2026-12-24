import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { HydratedDocument } from 'mongoose';
import { indexOptions } from '../../../infrastructure/documents/indexes';
import { tenantScopePlugin } from '../../../infrastructure/documents/tenant-scope';
import { USER_INDEXES } from '../constants/user.indexes';
import { UserStatus, UserRole } from '../constants/user.enums';

export { UserStatus, UserRole };

export type UserDocument = HydratedDocument<User>;

/**
 * Soft delete pattern:
 *   deletedAt = null       → active, appears in all normal queries
 *   deletedAt = <Date>     → soft-deleted, filtered out by default
 *
 * Why soft delete instead of hard delete?
 *   - Data recovery: you can restore a deleted user without a backup
 *   - Audit trail: you know when and can log who deleted it
 *   - Foreign keys: other records (orders, events) still reference the user id
 *   - GDPR: "right to erasure" — separately handle PII scrubbing vs record deletion
 *
 * How it works here:
 *   UserRepository.delete() sets deletedAt = new Date() (soft delete)
 *   UserRepository.anonymize() removes the personal data later; the document stays
 *   All find queries filter { deletedAt: null } automatically
 */

/** What identifies the person, encrypted (repositories/personal-data.cipher.ts). */
@Schema({ _id: false })
export class SealedPersonalData {
  /** The person's own key, wrapped by the master key. */
  @Prop({ type: String, required: true })
  key: string;

  @Prop({ type: String })
  name?: string;

  @Prop({ type: String })
  email?: string;

  @Prop({ type: String })
  age?: string;
}

@Schema({ timestamps: true, versionKey: false })
export class User {
  /**
   * UserRepository answers with `name`, `email` and `age` readable; what
   * MongoDB holds is `personal`, no name or age, and as `email` a fingerprint
   * to find and compare it by. Only a record written before they were
   * encrypted, or one that was anonymized, holds plain values here.
   */
  @Prop({ trim: true })
  name: string;

  @Prop({ required: true, lowercase: true })
  email: string;

  @Prop()
  age?: number;

  @Prop({ type: SchemaFactory.createForClass(SealedPersonalData) })
  personal?: SealedPersonalData;

  @Prop({ type: String, enum: UserStatus, default: UserStatus.ACTIVE })
  status: UserStatus;

  @Prop({ default: 0 })
  loginCount: number;

  @Prop({ type: [String], enum: UserRole, default: [UserRole.MEMBER] })
  roles: UserRole[];

  @Prop({ required: true })
  tenantId: string;

  /**
   * The user who added this one, when somebody did; unset for whoever signed
   * up. The id outlives both accounts, so a chain of invitations stays whole.
   */
  @Prop({ type: String })
  invitedBy?: string;

  // Signed into every access and refresh token; bumping it ends every
  // session issued before (password, email, role or status change).
  @Prop({ default: 0 })
  tokenVersion: number;

  /**
   * The create request's idempotency key and who sent it (`user:<id>` or
   * `ip:<address>`), written with the user in its transaction. A repeat of
   * the request finds the user by them instead of creating a second one
   * (constants/user.indexes.ts, USER_IDEMPOTENCY_INDEX). Never returned.
   */
  @Prop({ type: String, select: false })
  idempotencyKey?: string;

  @Prop({ type: String, select: false })
  idempotencyRequester?: string;

  // Soft delete — null means active, a date means deleted
  @Prop({ type: Date, default: null })
  deletedAt: Date | null;

  /**
   * When the personal data of this deleted user was removed
   * (UserRepository.anonymize); null while it is still held.
   */
  @Prop({ type: Date, default: null })
  anonymizedAt: Date | null;

  createdAt?: Date;
  updatedAt?: Date;
}

export const UserSchema = SchemaFactory.createForClass(User);
UserSchema.plugin(tenantScopePlugin);

// Every index is declared in constants/user.indexes.ts, with the query it
// serves; tenantId leads each key because the tenant fence adds it to every
// filter. The migrations build them (migrations/mongo/0001-user-indexes.ts)
// and UserRepository refuses to boot without the unique ones.
for (const spec of USER_INDEXES) {
  UserSchema.index({ ...spec.key }, indexOptions(spec));
}
