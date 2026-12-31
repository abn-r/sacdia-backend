import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { QuarterlyReportsService } from './quarterly-reports.service';
import { DistributedLockService } from '../common/services/distributed-lock.service';
import { CronRunLogger } from '../common/services/cron-run-logger.service';
import {
  FREEZE_GRACE_CONFIG_KEY,
  parseFreezeGraceDays,
} from '../reports/periodic-report-data.service';

const CRON_NAME = 'quarterly-reports-auto-generate';
const LOCK_KEY = `cron:${CRON_NAME}`;

@Injectable()
export class QuarterlyReportsCronService {
  private readonly logger = new Logger(QuarterlyReportsCronService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly quarterlyReportsService: QuarterlyReportsService,
    private readonly lockService: DistributedLockService,
    private readonly cronLogger: CronRunLogger,
  ) {}

  /**
   * Runs daily at 03:00 UTC as an idempotent catch-up: freezes (finalizes) the
   * quarterly report of every club section that owes one, for every quarter that ended more
   * than `reports.periodic_freeze_grace_days` days ago and is not frozen yet,
   * so the last monthly report of the quarter can still be submitted.
   * It also recomputes the drafts still in progress, so reading a report
   * never writes.
   * Feature flag: reports.quarterly_auto_generate_enabled must be 'true'.
   */
  @Cron('0 3 * * *', { name: CRON_NAME, timeZone: 'UTC' })
  async handleAutoGenerate(): Promise<void> {
    const acquired = await this.lockService.tryAcquire(
      LOCK_KEY,
      23 * 60 * 60 * 1000,
    );

    if (!acquired) {
      this.logger.debug(
        'Another instance is handling the quarterly reports freeze — skipping',
      );
      await this.cronLogger.trackSkipped(CRON_NAME, 'lock_not_acquired');
      return;
    }

    try {
      await this.cronLogger.track(CRON_NAME, async () => {
        const enabledConfig = await this.prisma.system_config.findUnique({
          where: { config_key: 'reports.quarterly_auto_generate_enabled' },
        });

        if (!enabledConfig || enabledConfig.config_value !== 'true') {
          this.logger.log('Quarterly auto-generation is disabled. Skipping.');
          return { itemsProcessed: 0 };
        }

        const graceConfig = await this.prisma.system_config.findUnique({
          where: { config_key: FREEZE_GRACE_CONFIG_KEY },
        });
        const graceDays = parseFreezeGraceDays(graceConfig?.config_value);

        const result =
          await this.quarterlyReportsService.freezeDueReports(graceDays);

        this.logger.log(
          `Quarterly freeze complete (grace ${graceDays}d): ` +
            `${result.success} frozen, ${result.refreshed} drafts refreshed, ${result.skipped} skipped, ${result.errors} errors`,
        );

        return { itemsProcessed: result.success };
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.error(`Fatal error in quarterly reports freeze: ${msg}`);
    } finally {
      await this.lockService.release(LOCK_KEY);
    }
  }
}
