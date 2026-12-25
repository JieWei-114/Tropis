import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { tenantScopePlugin } from '../../../infrastructure/documents/tenant-scope';

export const USER_LOOKUP_KEY_COLLECTION = 'user_lookup_keys';

/**
 * The key a tenant's emails are fingerprinted with (PersonalDataCipher),
 * wrapped by USER_DATA_KEY. Its id is the tenant's, so there can be only one,
 * and it never changes: the fingerprints of every user are made with it.
 */
@Schema({ collection: USER_LOOKUP_KEY_COLLECTION, versionKey: false })
export class UserLookupKey {
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ required: true })
  tenantId: string;

  @Prop({ required: true })
  wrapped: string;
}

export const UserLookupKeySchema = SchemaFactory.createForClass(UserLookupKey);
UserLookupKeySchema.plugin(tenantScopePlugin);
