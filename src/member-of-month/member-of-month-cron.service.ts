import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { MemberOfMonthService } from './member-of-month.service';
import { CronRunLogger } from '../common/services/cron-run-logger.service';
import { CronRunLock } from '../common/services/cron-run-lock.service';
import {
  ECCLESIASTICAL_YEAR_TIMEZONE,
  EcclesiasticalYearService,
} from '../common/services/ecclesiastical-year.service';
import { previousMonthInTimeZone } from '../common/clock/previous-month';

/**
 * Run-lock TTL (dead-process safety net only; released in `finally`). The loop
 * stops starting batches after 5 minutes, so a run lasts that plus one batch of
 * 10 sections; 15 minutes covers it. The job runs on days 1-3 and resumes from
 * `member_of_month_evaluations`, so a crash or a cut never loses a section.
 */
const RUN_LOCK_TTL_MS = 15 * 60 * 1000;

@Injectable()
export class MemberOfMonthCronService {
  private readonly logger = new Logger(MemberOfMonthCronService.name);

  constructor(
    private readonly memberOfMonthService: MemberOfMonthService,
    private readonly cronLogger: CronRunLogger,
    private readonly runLock: CronRunLock,
    private readonly ecclesiasticalYears: EcclesiasticalYearService,
  ) {}

  /**
   * Runs on days 1, 2 and 3 of each month at 00:05 in the ecclesiastical-year
   * zone and evaluates the previous month (read in that zone) for the club
   * sections that operate it and have no evaluation row for it yet
   * (`MemberOfMonthService.findSectionsToEvaluate`). A run that hits the
   * 5-minute budget leaves the rest to the next day's run.
   *
   * The closing month of an ecclesiastical year is evaluated by the year-end
   * closing, not here.
   */
  @Cron('5 0 1-3 * *', {
    name: 'member-of-month-auto-evaluate',
    timeZone: ECCLESIASTICAL_YEAR_TIMEZONE,
  })
  async handleAutoEvaluate(now: Date = new Date()): Promise<void> {
    this.logger.log(
      'Member of Month cron triggered — starting auto-evaluation...',
    );

    await this.runLock.runExclusive(
      'member-of-month-auto-evaluate',
      RUN_LOCK_TTL_MS,
      () =>
        this.cronLogger.track('member-of-month-auto-evaluate', async () => {
          const BATCH_SIZE = 10;
          const TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes
          const startTime = Date.now();

          const { month: prevMonth, year: prevYear } = previousMonthInTimeZone(
            now,
            ECCLESIASTICAL_YEAR_TIMEZONE,
          );
          const period = `${prevYear}-${String(prevMonth).padStart(2, '0')}`;

          const closingYear =
            await this.ecclesiasticalYears.findYearClosingInMonth(
              prevYear,
              prevMonth,
            );
          if (closingYear) {
            this.logger.log(
              `${period} is the closing month of ecclesiastical year ${closingYear.year_id} — left to the year-end closing.`,
            );
            return { itemsProcessed: 0 };
          }

          this.logger.log(`Evaluating member of the month for ${period}`);

          const sections =
            await this.memberOfMonthService.findSectionsToEvaluate(
              prevYear,
              prevMonth,
            );

          if (sections.length === 0) {
            this.logger.log(
              `No operating club section left to evaluate for ${period}. Skipping.`,
            );
            return { itemsProcessed: 0 };
          }

          this.logger.log(
            `Found ${sections.length} operating section(s). Processing in batches of ${BATCH_SIZE}...`,
          );

          let successCount = 0;
          let skipCount = 0;
          let errorCount = 0;
          let processedCount = 0;

          for (let i = 0; i < sections.length; i += BATCH_SIZE) {
            if (Date.now() - startTime > TIMEOUT_MS) {
              this.logger.warn(
                `Cron timeout after ${processedCount} sections processed. ` +
                  `${sections.length - i} section(s) remaining — the next daily run picks them up.`,
              );
              break;
            }

            const batch = sections.slice(i, i + BATCH_SIZE);

            const batchResults = await Promise.allSettled(
              batch.map((section) =>
                this.memberOfMonthService.runEvaluation(
                  section.club_section_id,
                  prevMonth,
                  prevYear,
                  { source: 'auto' },
                ),
              ),
            );

            batchResults.forEach((outcome, idx) => {
              const section = batch[idx];
              processedCount++;

              if (outcome.status === 'fulfilled') {
                if (outcome.value.winners.length === 0) {
                  skipCount++;
                  this.logger.debug(
                    `Section ${section.club_section_id} (${section.club_type_name ?? 'unnamed'}): no winners found`,
                  );
                } else {
                  successCount++;
                  this.logger.log(
                    `Section ${section.club_section_id} (${section.club_type_name ?? 'unnamed'}): ${outcome.value.winners.length} winner(s) selected`,
                  );
                }
              } else {
                errorCount++;
                const errorMessage =
                  outcome.reason instanceof Error
                    ? outcome.reason.message
                    : String(outcome.reason);
                this.logger.error(
                  `Failed to evaluate section ${section.club_section_id}: ${errorMessage}`,
                );
              }
            });
          }

          const elapsedMs = Date.now() - startTime;
          this.logger.log(
            `Cron completed: ${processedCount}/${sections.length} sections in ${elapsedMs}ms — ` +
              `${successCount} with winners, ${skipCount} with no data, ${errorCount} errors`,
          );

          return { itemsProcessed: successCount };
        }),
    );
  }
}
