import { Injectable, Logger, Optional } from '@nestjs/common';
import {
  AppBadRequestException,
  AppForbiddenException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { Cron } from '@nestjs/schedule';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import { CronRunLogger } from '../common/services/cron-run-logger.service';
import { manualTriggerPayload } from '../common/services/cron-run-context';
import {
  BACKGROUND_JOBS_QUEUE,
  BackgroundJobName,
  FinancePeriodCloseMonthPayload,
} from '../background-jobs/background-jobs.types';
import { GlobalRole } from '../common/authorization/roles';
import {
  ECCLESIASTICAL_YEAR_TIMEZONE,
  EcclesiasticalYearService,
} from '../common/services/ecclesiastical-year.service';
import { previousMonthInTimeZone } from '../common/clock/previous-month';
import type { Prisma } from '@prisma/client';
import {
  type FinancePeriod,
  uniqueSortedPeriods,
} from './finance-post-closing-history';

type CategoryBreakdownItem = {
  finance_category_id: number;
  name: string;
  type: number;
  total: number;
};
type SectionBreakdownItem = {
  club_section_id: number;
  club_type_name: string;
  income: number;
  expense: number;
  balance: number;
};
type Breakdown = {
  by_category: CategoryBreakdownItem[];
  by_section: SectionBreakdownItem[];
};

export type CloseMonthOptions = {
  replace?: boolean;
  closedAt?: Date;
};

export function closedPeriodKey(year: number, month: number): string {
  return `${year}-${month}`;
}

export function previousUtcMonth(date: Date): { month: number; year: number } {
  const currentMonth = date.getUTCMonth() + 1;
  const currentYear = date.getUTCFullYear();

  if (currentMonth === 1) {
    return { month: 12, year: currentYear - 1 };
  }

  return { month: currentMonth - 1, year: currentYear };
}

export function utcMonthClosedAt(year: number, month: number): Date {
  if (month === 12) {
    return new Date(Date.UTC(year + 1, 0, 1, 0, 0, 0, 0));
  }
  return new Date(Date.UTC(year, month, 1, 0, 0, 0, 0));
}

export function listUtcMonthsThroughPrevious(
  rangeStart: Date,
  now: Date,
): { year: number; month: number }[] {
  const end = previousUtcMonth(now);
  let year = rangeStart.getUTCFullYear();
  let month = rangeStart.getUTCMonth() + 1;
  const months: { year: number; month: number }[] = [];

  while (year < end.year || (year === end.year && month <= end.month)) {
    months.push({ year, month });
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }

  return months;
}

@Injectable()
export class FinancePeriodService {
  private readonly logger = new Logger(FinancePeriodService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly authorizationContext: AuthorizationContextService,
    private readonly cronLogger: CronRunLogger,
    @Optional()
    @InjectQueue(BACKGROUND_JOBS_QUEUE)
    private readonly financePeriodQueue: Queue | null,
    @Optional()
    private readonly ecclesiasticalYears?: EcclesiasticalYearService,
  ) {}

  async closeMonthForClub(
    clubId: number,
    year: number,
    month: number,
    closedBy: string | null = null,
    options: CloseMonthOptions = {},
  ) {
    // Same advisory lock as the finance writes: a write validated as "open"
    // either finishes before the snapshot is read or waits and sees the closing.
    return this.prisma.$transaction(
      async (tx) => {
        await this.lockPeriods(tx, clubId, [{ year, month }]);

        const existing = await tx.financePeriodClosing.findUnique({
          where: { club_id_year_month: { club_id: clubId, year, month } },
        });

        if (existing && !options.replace) {
          this.logger.debug(
            `Closing already exists for club ${clubId}, ${year}-${String(month).padStart(2, '0')}. Skipping.`,
          );
          return null;
        }

        const sections = await tx.club_sections.findMany({
          where: { main_club_id: clubId },
          select: {
            club_section_id: true,
            club_types: { select: { name: true } },
          },
        });

        const sectionIds = sections.map((s) => s.club_section_id);

        const movements = await tx.finances.findMany({
          where: {
            active: true,
            year,
            month,
            club_section_id: { in: sectionIds.length > 0 ? sectionIds : [-1] },
          },
          include: {
            finances_categories: {
              select: { finance_category_id: true, name: true, type: true },
            },
          },
        });

        let totalIncome = 0;
        let totalExpense = 0;

        for (const mov of movements) {
          if (mov.finances_categories.type === 0) {
            totalIncome += mov.amount;
          } else {
            totalExpense += mov.amount;
          }
        }

        const breakdown = this.buildBreakdown(movements, sections);

        const closingData = {
          club_id: clubId,
          year,
          month,
          total_income: totalIncome,
          total_expense: totalExpense,
          balance: totalIncome - totalExpense,
          movement_count: movements.length,
          breakdown: breakdown as any,
          closed_at: options.closedAt ?? new Date(),
          closed_by: closedBy,
        };

        if (existing && options.replace) {
          return tx.financePeriodClosing.update({
            where: {
              finance_period_closing_id: existing.finance_period_closing_id,
            },
            data: {
              total_income: closingData.total_income,
              total_expense: closingData.total_expense,
              balance: closingData.balance,
              movement_count: closingData.movement_count,
              breakdown: closingData.breakdown,
              closed_at: closingData.closed_at,
              closed_by: closingData.closed_by,
            },
          });
        }

        return tx.financePeriodClosing.create({
          data: closingData,
        });
      },
      { timeout: 30_000 },
    );
  }

  /**
   * Guards a write (create / update / delete) against a closed month.
   *
   * - Open month: nothing to check, returns `{ closed: false }`.
   * - Closed month: only super-admin, admin or assistant-admin may write (403
   *   FINANCE_PERIOD_CLOSED otherwise; assistant-admin acts as admin, decision
   *   2026-11-05). The route's FinancePolicy already keeps them inside their
   *   territory and the write must carry a closing note
   *   of 5 to 500 characters (400 FINANCE_CLOSED_PERIOD_NOTE_REQUIRED).
   *
   * Returns the trimmed note that the caller must store in `post_closing_note`.
   */
  async validatePeriodOpen(
    clubId: number,
    year: number,
    month: number,
    userId: string,
    note?: string | null,
    tx?: Prisma.TransactionClient,
  ): Promise<{ closed: boolean; note: string | null; closed_at: Date | null }> {
    const db = tx ?? this.prisma;
    const closing = await db.financePeriodClosing.findUnique({
      where: { club_id_year_month: { club_id: clubId, year, month } },
    });

    if (!closing) return { closed: false, note: null, closed_at: null };

    await this.assertGlobalAdmin(userId);
    return {
      closed: true,
      note: this.requireClosingNote(note),
      closed_at: closing.closed_at ?? null,
    };
  }

  /**
   * Transaction-scoped advisory locks, one per `(club, year, month)`, taken in
   * ascending period order so two writes that touch the same pair of months
   * (e.g. moving a movement in opposite directions) cannot deadlock. Released
   * at commit/rollback. `closeMonthForClub` takes the same lock.
   */
  async lockPeriods(
    tx: Prisma.TransactionClient,
    clubId: number,
    periods: ReadonlyArray<FinancePeriod>,
  ): Promise<void> {
    for (const p of uniqueSortedPeriods(periods)) {
      const key = `finance-period:${clubId}:${p.year}:${p.month}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
    }
  }

  /** Whether the user may write in a closed month (admin roles only). */
  async canWriteClosedPeriod(userId: string): Promise<boolean> {
    return this.authorizationContext.hasAnyGlobalRole(userId, [
      GlobalRole.ADMIN,
      GlobalRole.ASSISTANT_ADMIN,
      GlobalRole.SUPER_ADMIN,
    ]);
  }

  /**
   * Which of the given months are closed for the club, with the moment each
   * was closed. Keys are `year-month` (see {@link closedPeriodKey}); months
   * that are open are absent.
   */
  async getClosedPeriods(
    clubId: number,
    periods: Array<{ year: number; month: number }>,
  ): Promise<Map<string, Date>> {
    const unique = new Map<string, { year: number; month: number }>();
    for (const p of periods) unique.set(closedPeriodKey(p.year, p.month), p);
    if (unique.size === 0) return new Map();

    const closings = await this.prisma.financePeriodClosing.findMany({
      where: {
        club_id: clubId,
        OR: [...unique.values()].map((p) => ({ year: p.year, month: p.month })),
      },
      select: { year: true, month: true, closed_at: true },
    });
    return new Map(
      closings.map((c) => [closedPeriodKey(c.year, c.month), c.closed_at]),
    );
  }

  /**
   * Which of the given months are closed for the club. Keys are `year-month`
   * (see {@link closedPeriodKey}).
   */
  async getClosedPeriodKeys(
    clubId: number,
    periods: Array<{ year: number; month: number }>,
  ): Promise<Set<string>> {
    return new Set((await this.getClosedPeriods(clubId, periods)).keys());
  }

  private async assertGlobalAdmin(userId: string): Promise<void> {
    if (!(await this.canWriteClosedPeriod(userId))) {
      throw new AppForbiddenException(ErrorCode.FINANCE_PERIOD_CLOSED);
    }
  }

  private requireClosingNote(note?: string | null): string {
    // The DB CHECK is char_length(btrim(note)) BETWEEN 5 AND 500: it counts
    // code points, not UTF-16 units, so an emoji is 1 there. `trim()` strips
    // a superset of what `btrim` strips (all Unicode whitespace vs. spaces),
    // and we store the trimmed value, so `btrim` is a no-op on it and both
    // sides measure the same string.
    const clean = typeof note === 'string' ? note.trim() : '';
    const length = Array.from(clean).length;
    if (length < 5 || length > 500) {
      throw new AppBadRequestException(
        ErrorCode.FINANCE_CLOSED_PERIOD_NOTE_REQUIRED,
      );
    }
    return clean;
  }

  @Cron('0 0 1 * *', {
    name: 'finance-period-closing',
    timeZone: ECCLESIASTICAL_YEAR_TIMEZONE,
  })
  async handleMonthlyClosing(): Promise<void> {
    const { month, year } = previousMonthInTimeZone(
      new Date(),
      ECCLESIASTICAL_YEAR_TIMEZONE,
    );
    const period = `${year}-${String(month).padStart(2, '0')}`;

    // The closing month of an ecclesiastical year is closed by the year-end
    // closing, after its last day ends; the monthly cron leaves it alone.
    const closingYear = await this.ecclesiasticalYears?.findYearClosingInMonth(
      year,
      month,
    );
    if (closingYear) {
      this.logger.log(
        `Finance period-closing cron: ${period} is the closing month of ecclesiastical year ${closingYear.year_id} — left to the year-end closing.`,
      );
      return;
    }

    this.logger.log(
      `Finance period-closing cron triggered for ${period} — enqueuing BullMQ job...`,
    );

    if (this.financePeriodQueue) {
      const jobData: FinancePeriodCloseMonthPayload = {
        triggeredAt: new Date().toISOString(),
        year,
        month,
        ...manualTriggerPayload(),
      };
      await this.financePeriodQueue.add(
        BackgroundJobName.FINANCE_PERIOD_CLOSE_MONTH,
        jobData,
        {
          attempts: 5,
          backoff: { type: 'exponential', delay: 60_000 }, // 1 min → 2 → 4 → 8 → 16 min
          removeOnComplete: { age: 7 * 86_400 },
          removeOnFail: { age: 30 * 86_400 },
        },
      );
      this.logger.log(
        `finance-period-closing job enqueued for ${period} with 5 attempts + exponential backoff`,
      );
    } else {
      // Redis unavailable — execute directly (no retry fallback)
      this.logger.warn(
        `BullMQ queue unavailable — running finance-period closing for ${period} directly (no retry)`,
      );
      await this.runMonthlyClosing(year, month);
    }
  }

  /**
   * Runs the full batched monthly-closing loop for the given year/month.
   * Called by the BullMQ processor (with retry) and as a direct fallback
   * when Redis is unavailable.
   *
   * Idempotency: closeMonthForClub() returns null when the period is already
   * closed, so retries are safe.
   */
  async runMonthlyClosing(
    year: number,
    month: number,
  ): Promise<{ itemsProcessed: number }> {
    const period = `${year}-${String(month).padStart(2, '0')}`;
    this.logger.log(`Starting monthly period closing for ${period}...`);

    return this.cronLogger.track('finance-period-closing', async () => {
      const BATCH_SIZE = 50;
      let offset = 0;
      let totalProcessed = 0;
      let successCount = 0;
      let skipCount = 0;
      let errorCount = 0;

      while (true) {
        const clubs = await this.prisma.clubs.findMany({
          where: { active: true },
          select: { club_id: true, name: true },
          skip: offset,
          take: BATCH_SIZE,
          orderBy: { club_id: 'asc' },
        });

        if (clubs.length === 0) break;

        for (const club of clubs) {
          totalProcessed++;
          try {
            const result = await this.closeMonthForClub(
              club.club_id,
              year,
              month,
            );
            if (result) {
              successCount++;
              this.logger.log(
                `Closed period ${period} for club "${club.name}" (ID: ${club.club_id})`,
              );
            } else {
              skipCount++;
            }
          } catch (error) {
            errorCount++;
            const message =
              error instanceof Error ? error.message : String(error);
            this.logger.error(
              `Failed to close period ${period} for club "${club.name}" (ID: ${club.club_id}): ${message}`,
            );
          }
        }

        offset += BATCH_SIZE;
      }

      this.logger.log(
        `Period closing complete for ${period}: ${successCount} closed, ${skipCount} skipped (already closed), ${errorCount} errors, ${totalProcessed} total`,
      );

      return { itemsProcessed: totalProcessed };
    });
  }

  async rebuildCompletedClosings(now = new Date()): Promise<{
    months: number;
    itemsProcessed: number;
    rebuilt: number;
  }> {
    const activeYear = await this.prisma.ecclesiastical_years.findFirst({
      where: { active: true },
      select: { start_date: true },
    });

    if (!activeYear) {
      this.logger.warn(
        'No active ecclesiastical year — skipping finance period rebuild',
      );
      return { months: 0, itemsProcessed: 0, rebuilt: 0 };
    }

    const months = listUtcMonthsThroughPrevious(activeYear.start_date, now);
    const BATCH_SIZE = 50;
    let itemsProcessed = 0;
    let rebuilt = 0;

    for (const { year, month } of months) {
      const closedAt = utcMonthClosedAt(year, month);
      const period = `${year}-${String(month).padStart(2, '0')}`;
      let offset = 0;

      while (true) {
        const clubs = await this.prisma.clubs.findMany({
          where: { active: true },
          select: { club_id: true, name: true },
          skip: offset,
          take: BATCH_SIZE,
          orderBy: { club_id: 'asc' },
        });

        if (clubs.length === 0) break;

        for (const club of clubs) {
          itemsProcessed += 1;
          try {
            const result = await this.closeMonthForClub(
              club.club_id,
              year,
              month,
              null,
              { replace: true, closedAt },
            );
            if (result) {
              rebuilt += 1;
              this.logger.log(
                `Rebuilt period ${period} for club "${club.name}" (ID: ${club.club_id})`,
              );
            }
          } catch (error) {
            const message =
              error instanceof Error ? error.message : String(error);
            this.logger.error(
              `Failed to rebuild period ${period} for club "${club.name}" (ID: ${club.club_id}): ${message}`,
            );
          }
        }

        offset += BATCH_SIZE;
      }
    }

    this.logger.log(
      `Finance period rebuild complete: ${rebuilt} snapshots across ${months.length} months`,
    );

    return { months: months.length, itemsProcessed, rebuilt };
  }

  private buildBreakdown(
    movements: Array<{
      amount: number;
      club_section_id: number | null;
      finance_category_id: number;
      finances_categories: {
        finance_category_id: number;
        name: string;
        type: number;
      };
    }>,
    sections: Array<{
      club_section_id: number;
      club_types: { name: string | null } | null;
    }>,
  ): Breakdown {
    const categoryMap = new Map<number, CategoryBreakdownItem>();
    for (const mov of movements) {
      const cat = mov.finances_categories;
      const existing = categoryMap.get(cat.finance_category_id);
      if (existing) {
        existing.total += mov.amount;
      } else {
        categoryMap.set(cat.finance_category_id, {
          finance_category_id: cat.finance_category_id,
          name: cat.name,
          type: cat.type,
          total: mov.amount,
        });
      }
    }

    const sectionMap = new Map<number, SectionBreakdownItem>();
    for (const section of sections) {
      sectionMap.set(section.club_section_id, {
        club_section_id: section.club_section_id,
        club_type_name: section.club_types?.name ?? 'Unknown',
        income: 0,
        expense: 0,
        balance: 0,
      });
    }

    for (const mov of movements) {
      if (mov.club_section_id === null) continue;
      const sectionEntry = sectionMap.get(mov.club_section_id);
      if (!sectionEntry) continue;
      if (mov.finances_categories.type === 0) {
        sectionEntry.income += mov.amount;
      } else {
        sectionEntry.expense += mov.amount;
      }
      sectionEntry.balance = sectionEntry.income - sectionEntry.expense;
    }

    return {
      by_category: Array.from(categoryMap.values()),
      by_section: Array.from(sectionMap.values()),
    };
  }
}
