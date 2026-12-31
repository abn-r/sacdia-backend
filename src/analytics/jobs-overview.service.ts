import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import {
  AppNotFoundException,
  AppConflictException,
  AppBadRequestException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { NOTIFICATIONS_QUEUE } from '../notifications/notifications.processor';
import { ACHIEVEMENTS_QUEUE } from '../achievements/achievements.constants';
import { EMAIL_QUEUE } from '../common/email/email.queue';
import { BACKGROUND_JOBS_QUEUE } from '../background-jobs/background-jobs.types';
import { MASTER_HONORS_QUEUE } from '../honors/master-honors.constants';
import { CERTIFICATE_OCR_QUEUE } from '../certificate-bulk-imports/ocr/certificate-ocr.queue';
import { sanitizeFailureReason } from '../common/utils/sanitize-failure-reason';

export interface JobCounts {
  name: string;
  waiting: number;
  active: number;
  completed: number;
  failed: number;
  delayed: number;
  paused: number;
}

export interface FailedJob {
  job_id: string | number | null;
  queue: string;
  name: string;
  failed_reason: string | null;
  attempts: number;
  timestamp: string | null;
}

export interface JobsOverviewDto {
  queues: JobCounts[];
  recent_failed: FailedJob[];
}

@Injectable()
export class JobsOverviewService {
  constructor(
    @InjectQueue(NOTIFICATIONS_QUEUE)
    private readonly notificationsQueue: Queue,
    @InjectQueue(ACHIEVEMENTS_QUEUE)
    private readonly achievementsQueue: Queue,
    @InjectQueue(EMAIL_QUEUE)
    private readonly emailQueue: Queue,
    @InjectQueue(BACKGROUND_JOBS_QUEUE)
    private readonly backgroundJobsQueue: Queue,
    @InjectQueue(MASTER_HONORS_QUEUE)
    private readonly masterHonorsQueue: Queue,
    @InjectQueue(CERTIFICATE_OCR_QUEUE)
    private readonly certificateOcrQueue: Queue,
  ) {}

  /** Single name -> queue map; insertion order is the order of the response. */
  private queueMap(): Record<string, Queue> {
    return {
      [NOTIFICATIONS_QUEUE]: this.notificationsQueue,
      [EMAIL_QUEUE]: this.emailQueue,
      [ACHIEVEMENTS_QUEUE]: this.achievementsQueue,
      [BACKGROUND_JOBS_QUEUE]: this.backgroundJobsQueue,
      [MASTER_HONORS_QUEUE]: this.masterHonorsQueue,
      [CERTIFICATE_OCR_QUEUE]: this.certificateOcrQueue,
    };
  }

  async getOverview(): Promise<JobsOverviewDto> {
    const queues = Object.entries(this.queueMap()).map(([name, queue]) => ({
      name,
      queue,
    }));

    const queueStats: JobCounts[] = await Promise.all(
      queues.map(async ({ name, queue }) => {
        // BullMQ 6 dropped JobType 'paused'; paused-queue jobs count as waiting.
        const counts = await queue.getJobCounts(
          'waiting',
          'active',
          'completed',
          'failed',
          'delayed',
        );
        return {
          name,
          waiting: counts.waiting ?? 0,
          active: counts.active ?? 0,
          completed: counts.completed ?? 0,
          failed: counts.failed ?? 0,
          delayed: counts.delayed ?? 0,
          paused: 0,
        };
      }),
    );

    const failedGroups = await Promise.all(
      queues.map(async ({ name, queue }) => {
        const jobs = await queue.getFailed(0, 19);
        return jobs.map<FailedJob>((j) => ({
          job_id: j.id ?? null,
          queue: name,
          name: j.name,
          // Raw reason (Prisma errors, stack frames, server paths) stays in logs;
          // the API only exposes a trimmed, path-free message.
          failed_reason: sanitizeFailureReason(j.failedReason),
          attempts: j.attemptsMade,
          timestamp: j.finishedOn ? new Date(j.finishedOn).toISOString() : null,
        }));
      }),
    );

    const recent_failed = failedGroups
      .flat()
      .sort((a, b) => (b.timestamp ?? '').localeCompare(a.timestamp ?? ''))
      .slice(0, 50);

    return { queues: queueStats, recent_failed };
  }

  /**
   * Returns a lightweight health snapshot for a single queue.
   * Corresponds to GET /api/v1/admin/analytics/queues/:queueName/health
   */
  async getQueueHealth(queueName: string): Promise<{
    name: string;
    active: number;
    waiting: number;
    completed: number;
    failed: number;
    delayed: number;
    paused: boolean;
  }> {
    const queue = this.queueMap()[queueName];
    if (!queue) {
      throw new AppNotFoundException(ErrorCode.ANALYTICS_QUEUE_NOT_FOUND);
    }

    const [counts, isPaused] = await Promise.all([
      queue.getJobCounts('active', 'waiting', 'completed', 'failed', 'delayed'),
      queue.isPaused(),
    ]);

    return {
      name: queueName,
      active: counts.active ?? 0,
      waiting: counts.waiting ?? 0,
      completed: counts.completed ?? 0,
      failed: counts.failed ?? 0,
      delayed: counts.delayed ?? 0,
      paused: isPaused,
    };
  }

  async retryFailedJob(queueName: string, jobId: string): Promise<void> {
    if (!this.notificationsQueue || !this.achievementsQueue) {
      throw new ServiceUnavailableException(
        'Queues unavailable (Redis not configured)',
      );
    }

    const queue = this.queueMap()[queueName];
    if (!queue)
      throw new AppNotFoundException(ErrorCode.ANALYTICS_QUEUE_NOT_FOUND);

    const job = await queue.getJob(jobId);
    if (!job) throw new AppNotFoundException(ErrorCode.ANALYTICS_JOB_NOT_FOUND);

    const state = await job.getState();
    if (state === 'active') {
      throw new AppConflictException(ErrorCode.ANALYTICS_JOB_ACTIVE);
    }
    if (state !== 'failed') {
      throw new AppBadRequestException(ErrorCode.ANALYTICS_JOB_RETRY_FAILED);
    }

    await job.retry();
  }
}
