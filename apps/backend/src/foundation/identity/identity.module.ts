import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { CryptoModule } from '../../infrastructure/crypto/crypto.module';
import { DocumentsModule } from '../../infrastructure/documents/documents.module';
import { CredentialsRepository } from './repositories/credentials.repository';
import { Credentials, CredentialsSchema } from './schemas/credentials.schema';
import { CredentialsService } from './services/credentials.service';

/**
 * Credentials: what accounts sign in with. Used by the user unit (which
 * creates and deletes accounts) and by auth (which signs them in); it knows
 * neither.
 */
@Module({
  imports: [
    DocumentsModule.forRoot(),
    CryptoModule.forRoot(),
    MongooseModule.forFeature([
      { name: Credentials.name, schema: CredentialsSchema },
    ]),
  ],
  providers: [CredentialsRepository, CredentialsService],
  exports: [CredentialsService],
})
export class IdentityModule {}
