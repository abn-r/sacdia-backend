import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DistributedLockService } from '../common/services/distributed-lock.service';
import { CronRunLogger } from '../common/services/cron-run-logger.service';
import { ECCLESIASTICAL_YEAR_TIMEZONE } from '../common/services/ecclesiastical-year.service';
import { YearCutService } from '../year-cut/year-cut.service';
import { YearEndClosureService } from './year-end-closure.service';

/** Dead-process safety net only; the lock is released in `finally`. */
const LOCK_TTL_MS = 23 * 60 * 60 * 1000;

export const YEAR_END_JOB_NAME = 'ecclesiastical-year-close';
export const YEAR_END_LOCK_KEY = 'cron:ecclesiastical-year-close';

@Injectable()
export class YearEndCronService implements OnModuleInit {
  private readonly logger = new Logger(YearEndCronService.name);

  constructor(
    private readonly closure: YearEndClosureService,
    private readonly yearCut: YearCutService,
    private readonly lockService: DistributedLockService,
    private readonly cronLogger: CronRunLogger,
  ) {}

  /**
   * Recovers a closing missed while the process was down. It does not block
   * the boot: the closing may take minutes.
   */
  onModuleInit(): void {
    void this.handleYearEnd().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Year-end recovery at boot failed: ${message}`);
    });
  }

  /**
   * Daily at 00:00 in the ecclesiastical-year zone: the advance notices (30
   * and 7 days before E), then the closing of every year whose last day
   * already ended, then the retries of recent closings. Runs before the year
   * cut (06:05 UTC), which waits for a pending closing; when a year closes
   * here, the cut runs right after it.
   */
  @Cron('0 0 * * *', {
    name: YEAR_END_JOB_NAME,
    timeZone: ECCLESIASTICAL_YEAR_TIMEZONE,
  })
  async handleYearEnd(now: Date = new Date()): Promise<void> {
    const acquired = await this.lockService.tryAcquire(
      YEAR_END_LOCK_KEY,
      LOCK_TTL_MS,
    );
    if (!acquired) {
      this.logger.debug('Another instance is handling the year-end closing');
      await this.cronLogger.trackSkipped(
        YEAR_END_JOB_NAME,
        'lock_not_acquired',
      );
      return;
    }

    try {
      await this.cronLogger.track(YEAR_END_JOB_NAME, async () => {
        let notices = 0;
        try {
          notices = await this.closure.sendAdvanceNotices(now);
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          this.logger.error(`Year-end advance notices failed: ${message}`);
        }

        const summary = await this.closure.runDueClosings(now);
        this.logger.log(
          `Year-end run: closed=${summary.closed}, failed=${summary.failed}, ` +
            `leftoversRetried=${summary.leftoversRetried}, notices=${notices}`,
        );

        if (summary.closed > 0) {
          try {
            await this.yearCut.applyCut(now);
          } catch (error) {
            const message =
              error instanceof Error ? error.message : String(error);
            this.logger.error(
              `Year cut after the closing failed (the 06:05 UTC run retries it): ${message}`,
            );
          }
        }

        if (summary.failed > 0) {
          throw new Error(
            `${summary.failed} year-end closing(s) failed; the next run resumes them`,
          );
        }
        return {
          itemsProcessed: summary.closed + summary.leftoversRetried + notices,
        };
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Year-end cron failed: ${message}`);
    } finally {
      await this.lockService.release(YEAR_END_LOCK_KEY);
    }
  }
}
