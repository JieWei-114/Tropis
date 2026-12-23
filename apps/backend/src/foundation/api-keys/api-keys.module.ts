import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { API_KEY_DIRECTORY } from '../../kernel/auth/api-key-directory.port';
import { RequestSignaturesModule } from '../../infrastructure/crypto/request-signatures.module';
import { DocumentsModule } from '../../infrastructure/documents/documents.module';
import { ApiKeyRepository } from './repositories/api-key.repository';
import { ApiKey, ApiKeySchema } from './schemas/api-key.schema';
import { ApiKeyService } from './services/api-key.service';

/** The partner API key registry, without a transport. */
@Module({
  imports: [
    DocumentsModule.forRoot(),
    RequestSignaturesModule.forRoot(),
    MongooseModule.forFeature([{ name: ApiKey.name, schema: ApiKeySchema }]),
  ],
  providers: [
    ApiKeyRepository,
    ApiKeyService,
    { provide: API_KEY_DIRECTORY, useExisting: ApiKeyService },
  ],
  exports: [ApiKeyService, API_KEY_DIRECTORY],
})
export class ApiKeysModule {}
