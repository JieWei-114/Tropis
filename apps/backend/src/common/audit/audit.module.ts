import { Module } from '@nestjs/common';
import { OutboxModule } from '../../infrastructure/outbox/outbox.module';
import { AuditLogService } from './audit-log.service';
import { AuditInterceptor } from './audit.interceptor';

/**
 * The security audit trail: AuditLogService records through the outbox,
 * AuditWorkerModule writes AUDIT_LOG_TABLE. The RPC server records every @Audited call; a role
 * with an HTTP surface registers AuditInterceptor as an APP_INTERCEPTOR.
 */
@Module({
  imports: [OutboxModule.forRoot()],
  providers: [AuditLogService, AuditInterceptor],
  exports: [AuditLogService, AuditInterceptor],
})
export class AuditModule {}
