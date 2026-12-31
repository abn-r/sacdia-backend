import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { SchedulerRegistry } from '@nestjs/schedule';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { AppNotFoundException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import {
  runWithManualCronContext,
  type CronRunOutcome,
  type CronRunStatus,
  type ManualCronContext,
} from '../../common/services/cron-run-context';
import { CronRunLock } from '../../common/services/cron-run-lock.service';
import {
  CRON_JOB_DEFINITIONS,
  describeCronJob,
  findCronJob,
  readCronOptions,
  type CronJobDefinition,
  type CronJobListItem,
} from './cron-job.registry';

/**
 * Safety net for the run lock: it is always released in `finally`, the TTL only
 * matters if the process dies mid-run. Longer than the slowest job we expect to
 * await in a request; if a run still outlives it, the owner-checked release
 * leaves a newer holder's lock alone.
 */
const MANUAL_RUN_LOCK_TTL_MS = 10 * 60 * 1000;

export interface CronJobRunResult {
  job_name: string;
  /** cron_run_log row of the run; null when the job writes none (or enqueued). */
  run_id: number | null;
  status: CronRunStatus;
  items_processed: number | null;
  duration_ms: number;
  error_message: string | null;
  /**
   * true when the handler only enqueued the work in BullMQ: the worker
   * finishes it later and writes its own (manual-marked) cron_run_log row.
   */
  enqueued: boolean;
}

type CronJob = ReturnType<SchedulerRegistry['getCronJob']>;

type CronHandler = () => Promise<unknown>;

const CRON_RUN_STATUS_LABELS: Record<string, string> = {
  success: 'correcta',
  failed: 'fallida',
  skipped: 'omitida',
};

@Injectable()
export class AdminCronJobsService {
  private readonly logger = new Logger(AdminCronJobsService.name);

  constructor(
    private readonly moduleRef: ModuleRef,
    private readonly runLock: CronRunLock,
    private readonly auditLogs: AuditLogsService,
    private readonly schedulerRegistry: SchedulerRegistry,
  ) {}

  list(): CronJobListItem[] {
    return CRON_JOB_DEFINITIONS.map((def) => ({
      ...describeCronJob(def),
      runnable: this.resolveProvider(def) !== null,
      next_run_at: this.resolveNextRun(def),
    }));
  }

  /**
   * Next tick from the LIVE scheduler. Unnamed `@Cron`s are registered under
   * random UUIDs, so the live CronJob is matched by its raw cronTime source
   * and time zone. Never throws: any failure means "unknown" (null).
   */
  private resolveNextRun(def: CronJobDefinition): string | null {
    try {
      const options = readCronOptions(def);
      if (!options) return null;

      let live: CronJob | undefined;
      if (options.name) {
        try {
          live = this.schedulerRegistry.getCronJob(options.name);
        } catch {
          live = undefined;
        }
      }
      if (!live) {
        const wantedSource = String(options.cronTime);
        const wantedZone = options.timeZone ?? null;
        for (const candidate of this.schedulerRegistry.getCronJobs().values()) {
          const cronTime = candidate.cronTime as unknown as {
            source: unknown;
            timeZone?: string | null;
          };
          if (
            String(cronTime.source) === wantedSource &&
            (cronTime.timeZone ?? null) === wantedZone
          ) {
            live = candidate;
            break;
          }
        }
      }
      if (!live) return null;

      return live.nextDate().toJSDate().toISOString();
    } catch {
      return null;
    }
  }

  /**
   * Runs one allowlisted job NOW through the exact method the `@Cron`
   * decorator invokes (same CronRunLogger), awaited, under the job's run lock
   * (`cron-run:<job>`, the one its scheduled ticks take too: an overlap with
   * a tick returns `skipped`).
   * The request lasts as long as the job; inline jobs that walk every club can
   * take a while on a large dataset.
   */
  async run(jobName: string, actorUserId: string): Promise<CronJobRunResult> {
    const def = findCronJob(jobName);
    const provider = def ? this.resolveProvider(def) : null;
    if (!def || !provider) {
      throw new AppNotFoundException(ErrorCode.CRON_JOB_NOT_FOUND, { jobName });
    }

    const handler = (provider as Record<string, unknown>)[def.method] as
      CronHandler | undefined;
    if (typeof handler !== 'function') {
      throw new AppNotFoundException(ErrorCode.CRON_JOB_NOT_FOUND, { jobName });
    }

    const context: ManualCronContext = {
      triggeredBy: actorUserId,
      outcomes: [],
    };
    const startedAt = Date.now();
    const failure = await runWithManualCronContext(context, () =>
      this.invoke(def, () => handler.call(provider)),
    );

    const result = this.toResult(
      def,
      context.outcomes.at(-1),
      failure,
      Date.now() - startedAt,
    );
    await this.audit(actorUserId, result);
    return result;
  }

  /** Runs the handler under the job's run lock; resolves to its error, if any. */
  private async invoke(
    def: CronJobDefinition,
    call: () => Promise<unknown>,
  ): Promise<Error | null> {
    // Atomic and owner-checked (see CronRunLock). When the lock is taken
    // (a scheduled tick, or another manual run) `runExclusive` records the
    // `skipped` row the result is built from and the handler is not called.
    const outcome = await this.runLock.runExclusive(
      def.jobName,
      MANUAL_RUN_LOCK_TTL_MS,
      async (): Promise<Error | null> => {
        try {
          await call();
          return null;
        } catch (error) {
          // Handlers swallow their own errors after logging them; one that
          // rethrows (e.g. an unguarded inline run) still ends in a failed
          // result.
          this.logger.error(
            `Manual run of "${def.jobName}" failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
          return error instanceof Error ? error : new Error(String(error));
        }
      },
    );
    return outcome.ran ? outcome.value : null;
  }

  private toResult(
    def: CronJobDefinition,
    outcome: CronRunOutcome | undefined,
    failure: Error | null,
    durationMs: number,
  ): CronJobRunResult {
    if (failure) {
      return {
        job_name: def.jobName,
        run_id: outcome?.runId ?? null,
        status: 'failed',
        items_processed: outcome?.itemsProcessed ?? null,
        duration_ms: durationMs,
        error_message: failure.message,
        enqueued: false,
      };
    }
    if (outcome) {
      return {
        job_name: def.jobName,
        run_id: outcome.runId,
        status: outcome.status,
        items_processed: outcome.itemsProcessed,
        duration_ms: durationMs,
        error_message: outcome.errorMessage,
        enqueued: false,
      };
    }
    // No cron_run_log row was written during the request: either the handler
    // enqueued the work in BullMQ, or the job does not log its runs.
    return {
      job_name: def.jobName,
      run_id: null,
      status: 'completed',
      items_processed: null,
      duration_ms: durationMs,
      error_message: null,
      enqueued: def.queueBacked === true,
    };
  }

  private async audit(
    actorUserId: string,
    result: CronJobRunResult,
  ): Promise<void> {
    await this.auditLogs.recordEvent({
      entity_type: 'cron_job',
      entity_id: result.job_name,
      action: 'admin.cron_job.run',
      actor_user_id: actorUserId,
      actor_kind: 'user',
      result: result.status === 'failed' ? 'failed' : 'succeeded',
      summary: `Ejecución manual de la tarea ${result.job_name}: ${
        CRON_RUN_STATUS_LABELS[result.status] ?? result.status
      }`,
      changes: {
        job_name: result.job_name,
        status: result.status,
        run_id: result.run_id,
        items_processed: result.items_processed,
        duration_ms: result.duration_ms,
        error_message: result.error_message,
      },
    });
  }

  /** The live provider that owns the `@Cron` method, or null if not running. */
  private resolveProvider(def: CronJobDefinition): object | null {
    try {
      return this.moduleRef.get<object>(def.target, { strict: false });
    } catch {
      return null;
    }
  }
}
