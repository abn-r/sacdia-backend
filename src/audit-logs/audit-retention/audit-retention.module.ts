import { Module } from '@nestjs/common';
import { BackgroundJobsQueueModule } from '../../background-jobs/background-jobs-queue.module';
import { PrismaModule } from '../../prisma/prisma.module';
import { AuditLogsModule } from '../audit-logs.module';
import { AuditRetentionCronService } from './audit-retention-cron.service';
import { AuditRetentionService } from './audit-retention.service';

/**
 * Audit-log retention: the daily trigger (cron) and the worker-side service.
 * CommonModule (global) supplies FILE_STORAGE_SERVICE, CronRunLogger and the
 * distributed lock. Exports the service for BackgroundJobsProcessor.
 */
@Module({
  imports: [PrismaModule, AuditLogsModule, BackgroundJobsQueueModule],
  providers: [AuditRetentionService, AuditRetentionCronService],
  exports: [AuditRetentionService],
})
export class AuditRetentionModule {}
