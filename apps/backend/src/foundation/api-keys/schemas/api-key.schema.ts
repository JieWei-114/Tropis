import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { indexOptions } from '../../../infrastructure/documents/indexes';
import { tenantScopePlugin } from '../../../infrastructure/documents/tenant-scope';
import {
  API_KEY_COLLECTION,
  API_KEY_TENANT_INDEX,
} from '../constants/api-key.indexes';

/**
 * A partner's API key. A credential has a life (issued, rotated, revoked),
 * so it is a record and not configuration: stopping a leaked one is a call,
 * not a deployment. A revoked or expired key stays, for the audit trail.
 */
@Schema({ collection: API_KEY_COLLECTION, versionKey: false })
export class ApiKey {
  /** The key id, sent as X-Api-Key. */
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ required: true })
  tenantId: string;

  @Prop({ required: true })
  name: string;

  @Prop({ type: [String], required: true })
  scopes: string[];

  /** Opens only where the seal key is, and only for this tenant and key id. */
  @Prop({ required: true })
  sealedSecret: string;

  /** Id of the admin who issued it. */
  @Prop({ required: true })
  createdBy: string;

  @Prop({ type: Date, required: true })
  createdAt: Date;

  /** Absent: the deployment's default (RATE_LIMIT_API_KEY). */
  @Prop({ type: Number })
  requestsPerMinute?: number;

  @Prop({ type: Date })
  expiresAt?: Date;

  @Prop({ type: Date })
  revokedAt?: Date;

  @Prop({ type: Date })
  lastUsedAt?: Date;

  @Prop({ type: String })
  replacedBy?: string;
}

export const ApiKeySchema = SchemaFactory.createForClass(ApiKey);
ApiKeySchema.plugin(tenantScopePlugin);
ApiKeySchema.index(
  { ...API_KEY_TENANT_INDEX.key },
  indexOptions(API_KEY_TENANT_INDEX),
);
