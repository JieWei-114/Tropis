import { Module } from '@nestjs/common';
import { OlapModule } from '../../infrastructure/olap/olap.module';
import { AuditReader } from './audit-reader.service';

/** Reading the audit trail, for the operations API (admin role). */
@Module({
  imports: [OlapModule.forRoot()],
  providers: [AuditReader],
  exports: [AuditReader],
})
export class AuditReaderModule {}
