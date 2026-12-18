import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Cron } from '@nestjs/schedule';
import { Queue } from 'bullmq';
import {
  AuditLogsRetentionPayload,
  BACKGROUND_JOBS_QUEUE,
  BackgroundJobName,
  MAP_JOB_TO_CRON_KEY,
} from '../../background-jobs/background-jobs.types';
import { CronRunLogger } from '../../common/services/cron-run-logger.service';
import {
  getManualCronContext,
  manualTriggerPayload,
} from '../../common/services/cron-run-context';
import { DistributedLockService } from '../../common/services/distributed-lock.service';
import {
  AUDIT_RETENTION_JOB,
  AuditRetentionService,
} from './audit-retention.service';

const LOCK_KEY = `cron:${AUDIT_RETENTION_JOB}`;
/** Slightly under the 24h interval, like the other daily crons. */
const LOCK_TTL_MS = 23 * 60 * 60 * 1000;

/**
 * Daily 03:30 (Mexico City) trigger of the audit-log retention job. It only
 * enqueues the work onto the background-jobs queue (5 attempts, exponential
 * backoff); without Redis it runs the job directly. The job is a no-op until
 * AUDIT_RETENTION_ENABLED=true.
 */
@Injectable()
export class AuditRetentionCronService {
  private readonly logger = new Logger(AuditRetentionCronService.name);

  constructor(
    private readonly retention: AuditRetentionService,
    private readonly lockService: DistributedLockService,
    private readonly cronLogger: CronRunLogger,
    @Optional()
    @InjectQueue(BACKGROUND_JOBS_QUEUE)
    private readonly queue: Queue | null,
  ) {}

  @Cron('30 3 * * *', {
    name: AUDIT_RETENTION_JOB,
    timeZone: 'America/Mexico_City',
  })
  async handleRetention(): Promise<void> {
    const acquired = await this.lockService.tryAcquire(LOCK_KEY, LOCK_TTL_MS);
    if (!acquired) {
      this.logger.debug(
        'Another instance is running the audit retention — skipping',
      );
      await this.cronLogger.trackSkipped(
        AUDIT_RETENTION_JOB,
        'lock_not_acquired',
      );
      return;
    }

    try {
      if (this.queue) {
        const jobData: AuditLogsRetentionPayload = {
          triggeredAt: new Date().toISOString(),
          ...manualTriggerPayload(),
        };
        await this.queue.add(BackgroundJobName.AUDIT_LOGS_RETENTION, jobData, {
          attempts: 5,
          backoff: { type: 'exponential', delay: 60_000 },
          removeOnComplete: { age: 7 * 86_400 },
          removeOnFail: { age: 30 * 86_400 },
        });
        this.logger.log('audit-logs retention job enqueued');
      } else {
        this.logger.warn(
          'BullMQ queue unavailable — running audit retention directly (no retry)',
        );
        await this.cronLogger.track(
          MAP_JOB_TO_CRON_KEY[BackgroundJobName.AUDIT_LOGS_RETENTION]!,
          () => this.retention.runRetention(),
        );
      }
    } catch (error) {
      this.logger.error(
        `Error triggering audit retention: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      // An on-demand run has a human waiting: report the failure.
      if (getManualCronContext()) throw error;
    } finally {
      // The lock only prevents duplicate enqueues on the same tick.
      await this.lockService.release(LOCK_KEY);
    }
  }
}
