import { Module } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { AuditModule } from '../../../common/audit/audit.module';
import { PolicyModule } from '../../../infrastructure/policy/policy.module';
import { AuthorizationService } from './authorization.service';
import { AuthorizeGuard } from './authorize.guard';
import { HttpAccessCheck } from './http-access-check';

/** @Authorize enforcement: the policy decision, the HTTP guard and its boot check. */
@Module({
  imports: [PolicyModule.forRoot(), AuditModule, DiscoveryModule],
  providers: [AuthorizationService, AuthorizeGuard, HttpAccessCheck],
  exports: [AuthorizationService, AuthorizeGuard],
})
export class AuthzModule {}
