import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { indexOptions } from '../../../infrastructure/documents/indexes';
import { tenantScopePlugin } from '../../../infrastructure/documents/tenant-scope';
import {
  CREDENTIALS_COLLECTION,
  CREDENTIALS_PROVIDER_INDEX,
} from '../constants/credentials.indexes';

/**
 * What an account proves itself with. `_id` is the account's id, so the
 * lookup needs no index of its own and an account cannot have two.
 *
 * Kept apart from the profile (`users`) because the two are read by
 * different code: listing, searching or exporting users cannot return a
 * hash that is not in the document, whatever a query selects.
 */
@Schema({
  collection: CREDENTIALS_COLLECTION,
  timestamps: true,
  versionKey: false,
})
export class Credentials {
  @Prop({ required: true })
  tenantId: string;

  /** Absent on an account that signs in through a provider. */
  @Prop({ type: String })
  passwordHash?: string;

  /** 'google' | 'github' */
  @Prop({ type: String })
  provider?: string;

  /** The account's id at the provider. */
  @Prop({ type: String })
  providerId?: string;

  /** Set with the account's own soft delete, so restoring it restores this. */
  @Prop({ type: Date, default: null })
  deletedAt: Date | null;
}

export const CredentialsSchema = SchemaFactory.createForClass(Credentials);
CredentialsSchema.plugin(tenantScopePlugin);
CredentialsSchema.index(
  { ...CREDENTIALS_PROVIDER_INDEX.key },
  indexOptions(CREDENTIALS_PROVIDER_INDEX),
);
