import { Module } from '@nestjs/common';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { AuthAuditService } from './auth-audit.service';

/** Attributed LOGIN / LOGIN_FAILED / LOGOUT events (shared by password and social sign-in). */
@Module({
  imports: [AuditLogsModule],
  providers: [AuthAuditService],
  exports: [AuthAuditService],
})
export class AuthAuditModule {}
