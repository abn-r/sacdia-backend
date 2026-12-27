import { Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { I18nService } from 'nestjs-i18n';
import { PrismaService } from '../prisma/prisma.service';
import {
  EcclesiasticalYearService,
  ecclesiasticalYearName,
} from '../common/services/ecclesiastical-year.service';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import { InstitutionalHierarchyService } from '../common/services/institutional-hierarchy.service';
import {
  CatalogCacheService,
  CATALOG_CACHE_KEYS,
  CLASSES_CACHE_NAMESPACE,
} from '../catalogs/catalog-cache.service';
import { MonthlyReportsService } from '../monthly-reports/monthly-reports.service';
import { MemberOfMonthService } from '../member-of-month/member-of-month.service';
import { AnnualReportsService } from '../annual-reports/annual-reports.service';
import { QuarterlyReportsService } from '../quarterly-reports/quarterly-reports.service';
import { FinancePeriodService } from '../finances/finance-period.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ClubRole, GlobalRole } from '../common/authorization/roles';
import { commitYearClosing, type YearEndCommitResult } from './year-end-commit';
import {
  MONTHLY_REPORT_CLOSED_UNDELIVERED,
  UNEVALUATED_FOLDER_STATUSES,
  YEAR_END_AUDIT_ENTITY,
  YEAR_END_STEP_KEYS,
  type YearEndClosureStatus,
  type YearEndStepFailure,
  type YearEndStepKey,
  type YearEndStepOutcome,
  type YearEndStepState,
} from './year-end-closure.types';
import {
  dayAfterYear,
  daysUntilYearEnd,
  ecclesiasticalToday,
  findYearsDueForClosing,
  yearMonths,
  type YearBounds,
} from './year-end-schedule';

/** Attempts of a step inside one run; the next daily run tries again. */
const RUN_ATTEMPTS = 3;
/** The closing transaction touches every open row of the year. */
const COMMIT_TIMEOUT_MS = 5 * 60 * 1000;
/** Days after the closing during which leftovers are retried by ref. */
const LEFTOVER_RETRY_DAYS = 30;
const NOTICE_LANG = 'es';
const LOCAL_FIELD_ROLES = [GlobalRole.DIRECTOR_LF, GlobalRole.ASSISTANT_LF];
const CLUB_BOARD_ROLES = [
  ClubRole.DIRECTOR,
  ClubRole.DEPUTY_DIRECTOR,
  ClubRole.SECRETARY,
];
const ADVANCE_NOTICE_DAYS = 30;
const LAST_NOTICE_DAYS = 7;

type ClosureRow = {
  year_id: number;
  status: string;
  steps: Prisma.JsonValue;
};

export interface YearEndRunSummary {
  closed: number;
  failed: number;
  leftoversRetried: number;
}

/**
 * The automatic closing of the ecclesiastical year (contract
 * `cierre-automatico.md` §3). Runs the steps in order, stores each one's
 * attempts, figures and failures in `year_end_closures`, and resumes from the
 * first step not done: a run never repeats a finished step.
 */
@Injectable()
export class YearEndClosureService {
  private readonly logger = new Logger(YearEndClosureService.name);
  /** Pause between in-process retries of a step; tests set it to 0. */
  retryDelayMs = 2000;

  constructor(
    private readonly prisma: PrismaService,
    private readonly ecclesiasticalYears: EcclesiasticalYearService,
    private readonly monthlyReports: MonthlyReportsService,
    private readonly memberOfMonth: MemberOfMonthService,
    private readonly annualReports: AnnualReportsService,
    private readonly quarterlyReports: QuarterlyReportsService,
    private readonly financePeriod: FinancePeriodService,
    private readonly notifications: NotificationsService,
    private readonly i18n: I18nService,
    private readonly catalogCache: CatalogCacheService,
    private readonly authorizationContext: AuthorizationContextService,
    @Optional()
    private readonly hierarchy?: InstitutionalHierarchyService,
  ) {}

  /** Closes every year already due and retries the leftovers of recent closings. */
  async runDueClosings(now: Date = new Date()): Promise<YearEndRunSummary> {
    const summary: YearEndRunSummary = {
      closed: 0,
      failed: 0,
      leftoversRetried: 0,
    };
    const due = await findYearsDueForClosing(this.prisma, now);
    for (const year of due) {
      const status = await this.closeYear(year, now);
      if (status === 'completed') summary.closed += 1;
      else summary.failed += 1;
    }
    summary.leftoversRetried = await this.retryLeftovers(now);
    return summary;
  }

  async closeYear(
    year: YearBounds,
    now: Date = new Date(),
  ): Promise<YearEndClosureStatus> {
    const closure = await this.startClosure(year.year_id, now);
    if (closure.status === 'completed') return 'completed';
    const steps = readSteps(closure.steps);

    for (const key of YEAR_END_STEP_KEYS) {
      const step = steps.find((candidate) => candidate.key === key)!;
      if (step.status === 'done') continue;
      const done = await this.runStep(year, step, steps, now);
      await this.saveSteps(year.year_id, steps);
      if (!done) {
        await this.prisma.year_end_closures.update({
          where: { year_id: year.year_id },
          data: { status: 'failed' },
        });
        this.logger.error(
          `Year-end closing of year ${year.year_id} stopped at step "${key}"; the next run resumes it.`,
        );
        return 'failed';
      }
    }

    await this.prisma.year_end_closures.update({
      where: { year_id: year.year_id },
      data: {
        status: 'completed',
        finished_at: new Date(),
        totals: totalsOf(steps),
      },
    });
    this.logger.log(`Ecclesiastical year ${year.year_id} closed.`);
    return 'completed';
  }

  // ========================================
  // STEP RUNNER
  // ========================================

  private async runStep(
    year: YearBounds,
    step: YearEndStepState,
    steps: YearEndStepState[],
    now: Date,
  ): Promise<boolean> {
    let lastError: unknown = null;
    for (let attempt = 1; attempt <= RUN_ATTEMPTS; attempt += 1) {
      step.attempts += 1;
      try {
        const outcome = await this.executeStep(year, step, steps, now);
        if (step.status === 'done') return true;
        addCounts(step, outcome.counts);
        step.failures = outcome.failures;
        if (outcome.failures.length > 0 && attempt < RUN_ATTEMPTS) {
          await this.pause();
          continue;
        }
        markDone(step, outcome, now);
        return true;
      } catch (err) {
        lastError = err;
        this.logger.warn(
          `Year-end step "${step.key}" of year ${year.year_id} failed (attempt ${step.attempts}): ${errorMessage(err)}`,
        );
        if (attempt < RUN_ATTEMPTS) await this.pause();
      }
    }
    step.status = 'failed';
    step.failures = [{ ref: 'step', reason: errorMessage(lastError) }];
    return false;
  }

  private executeStep(
    year: YearBounds,
    step: YearEndStepState,
    steps: YearEndStepState[],
    now: Date,
  ): Promise<YearEndStepOutcome> {
    switch (step.key) {
      case 'member_of_month':
        return this.evaluateMemberOfMonth(year);
      case 'monthly_reports':
        return this.closeMonthlyReports(year);
      case 'periodic_reports':
        return this.freezePeriodicReports(year);
      case 'finance_period':
        return this.closeFinancePeriod(year);
      case 'commit':
        return this.commit(year, step, steps, now);
      case 'notices':
        return this.sendClosingNotices(year, steps);
    }
  }

  // ========================================
  // STEPS
  // ========================================

  /**
   * Step 1: Member of the month of the closing month, for the sections that
   * operate it (same universe as the monthly delivery) and have no
   * evaluation row yet.
   */
  private async evaluateMemberOfMonth(
    year: YearBounds,
  ): Promise<YearEndStepOutcome> {
    const { month, year: calendarYear } = closingMonth(year);
    const sections = await this.memberOfMonth.findSectionsToEvaluate(
      calendarYear,
      month,
    );

    const counts = { evaluated: 0, with_winners: 0 };
    const failures: YearEndStepFailure[] = [];
    for (const section of sections) {
      try {
        const result = await this.memberOfMonth.runEvaluation(
          section.club_section_id,
          month,
          calendarYear,
          { source: 'year_end' },
        );
        counts.evaluated += 1;
        if (result.winners.length > 0) counts.with_winners += 1;
      } catch (err) {
        failures.push({
          ref: `section:${section.club_section_id}`,
          reason: errorMessage(err),
        });
      }
    }
    return { counts, failures };
  }

  /**
   * Step 2: the closing-month report of every active enrollment is created
   * when missing, generated and delivered (`delivered_via = 'year_end'`);
   * earlier drafts and generated reports are delivered too. Every month of a
   * never-validated enrollment ends as "closed undelivered", never "late".
   */
  private async closeMonthlyReports(
    year: YearBounds,
  ): Promise<YearEndStepOutcome> {
    const counts = {
      created: 0,
      generated: 0,
      delivered: 0,
      closed_undelivered: 0,
    };
    const failures: YearEndStepFailure[] = [];
    const closing = closingMonth(year);
    const months = yearMonths(year);
    const monthFilter = months.map((period) => ({
      year: period.year,
      month: period.month,
    }));

    const enrollments = await this.prisma.club_enrollments.findMany({
      where: { ecclesiastical_year_id: year.year_id },
      select: { club_enrollment_id: true, status: true },
    });
    const activeIds = enrollments
      .filter((row) => row.status === 'active')
      .map((row) => row.club_enrollment_id);
    const unvalidatedIds = enrollments
      .filter((row) => row.status !== 'active' && row.status !== 'closed')
      .map((row) => row.club_enrollment_id);

    if (activeIds.length > 0) {
      const existing = await this.prisma.monthly_reports.findMany({
        where: {
          club_enrollment_id: { in: activeIds },
          year: closing.year,
          month: closing.month,
        },
        select: { club_enrollment_id: true },
      });
      const withRow = new Set(existing.map((row) => row.club_enrollment_id));
      for (const enrollmentId of activeIds) {
        if (withRow.has(enrollmentId)) continue;
        try {
          await this.monthlyReports.getOrCreateDraft(
            enrollmentId,
            closing.month,
            closing.year,
          );
          counts.created += 1;
        } catch (err) {
          failures.push({
            ref: `${enrollmentId}:${closing.year}:${closing.month}`,
            reason: errorMessage(err),
          });
        }
      }

      const open = await this.prisma.monthly_reports.findMany({
        where: {
          club_enrollment_id: { in: activeIds },
          status: { in: ['draft', 'generated'] },
          OR: monthFilter,
        },
        select: {
          monthly_report_id: true,
          club_enrollment_id: true,
          year: true,
          month: true,
          status: true,
        },
      });
      for (const report of open) {
        try {
          const delivered = await this.deliverReport(report);
          counts.generated += delivered.generated ? 1 : 0;
          counts.delivered += delivered.delivered ? 1 : 0;
        } catch (err) {
          failures.push({
            ref: `${report.club_enrollment_id}:${report.year}:${report.month}`,
            reason: errorMessage(err),
          });
        }
      }
    }

    if (unvalidatedIds.length > 0) {
      const created = await this.prisma.monthly_reports.createMany({
        data: unvalidatedIds.flatMap((enrollmentId) =>
          months.map((period) => ({
            club_enrollment_id: enrollmentId,
            year: period.year,
            month: period.month,
            status: MONTHLY_REPORT_CLOSED_UNDELIVERED,
          })),
        ),
        skipDuplicates: true,
      });
      const converted = await this.prisma.monthly_reports.updateMany({
        where: {
          club_enrollment_id: { in: unvalidatedIds },
          status: { in: ['draft', 'generated'] },
          OR: monthFilter,
        },
        data: { status: MONTHLY_REPORT_CLOSED_UNDELIVERED },
      });
      counts.closed_undelivered = created.count + converted.count;
    }

    return { counts, failures };
  }

  private async deliverReport(report: {
    monthly_report_id: string;
    status: string;
  }): Promise<{ generated: boolean; delivered: boolean }> {
    let generated = false;
    if (report.status === 'draft') {
      await this.monthlyReports.generate(report.monthly_report_id, 'system');
      generated = true;
    }
    const delivered = await this.monthlyReports.deliverAutomatically(
      report.monthly_report_id,
      'year_end',
    );
    return { generated, delivered };
  }

  /** Step 3: annual report and the year's quarters, frozen without grace. */
  private async freezePeriodicReports(
    year: YearBounds,
  ): Promise<YearEndStepOutcome> {
    const annual = await this.annualReports.freezeYearReports(year);
    const quarterly = await this.quarterlyReports.freezeYearQuarters(year);
    return {
      counts: {
        annual_frozen: annual.success,
        quarterly_frozen: quarterly.success,
      },
      failures: [...annual.failures, ...quarterly.failures],
    };
  }

  /** Step 4: the finance period of the closing month, club by club. */
  private async closeFinancePeriod(
    year: YearBounds,
  ): Promise<YearEndStepOutcome> {
    const { month, year: calendarYear } = closingMonth(year);
    const clubs = await this.prisma.clubs.findMany({
      where: { active: true },
      select: { club_id: true },
      orderBy: { club_id: 'asc' },
    });
    const counts = { closed: 0, already_closed: 0 };
    const failures: YearEndStepFailure[] = [];
    for (const club of clubs) {
      try {
        const closed = await this.financePeriod.closeMonthForClub(
          club.club_id,
          calendarYear,
          month,
        );
        if (closed) counts.closed += 1;
        else counts.already_closed += 1;
      } catch (err) {
        failures.push({
          ref: `club:${club.club_id}`,
          reason: errorMessage(err),
        });
      }
    }
    return { counts, failures };
  }

  /**
   * Step 5: the closing transaction. The step is marked done inside the same
   * transaction, so a crash right after it never runs it twice.
   */
  private async commit(
    year: YearBounds,
    step: YearEndStepState,
    steps: YearEndStepState[],
    now: Date,
  ): Promise<YearEndStepOutcome> {
    const folderContexts = await this.snapshotFolderContexts(year.year_id, now);
    const { result, doneStep } = await this.prisma.$transaction(
      async (tx) => {
        const committed = await commitYearClosing(tx, year, {
          now,
          folderContexts,
        });
        const outcome = commitOutcome(committed);
        const finished: YearEndStepState = {
          ...step,
          counts: { ...step.counts },
        };
        addCounts(finished, outcome.counts);
        markDone(finished, outcome, now);
        await tx.year_end_closures.update({
          where: { year_id: year.year_id },
          data: {
            steps: steps.map((candidate) =>
              candidate.key === step.key ? finished : candidate,
            ) as unknown as Prisma.InputJsonValue,
            next_year_id: committed.nextYearId,
            next_year_activated_at: committed.nextYearId ? now : null,
          },
        });
        await tx.audit_logs.create({
          data: {
            entity_type: YEAR_END_AUDIT_ENTITY,
            entity_id: String(year.year_id),
            action: 'YEAR_END_CLOSED',
            actor_kind: 'system',
            summary: `El sistema cerró el año eclesiástico ${year.year_id}`,
            changes: {
              counts: committed.counts,
              next_year_id: committed.nextYearId,
            },
            event_key: `year_end:${year.year_id}:closed`,
          },
        });
        return { result: committed, doneStep: finished };
      },
      { timeout: COMMIT_TIMEOUT_MS, maxWait: 30_000 },
    );
    Object.assign(step, doneStep);
    await this.invalidateCaches(result.affectedUserIds);
    return commitOutcome(result);
  }

  /** Step 6: the E + 1 notices. Each one is sent once (audit `event_key`). */
  private async sendClosingNotices(
    year: YearBounds,
    steps: YearEndStepState[],
  ): Promise<YearEndStepOutcome> {
    const counts = { sent: 0 };
    const failures: YearEndStepFailure[] = [];
    const label = ecclesiasticalYearName(year);
    const commitDetails = (steps.find((step) => step.key === 'commit')
      ?.details ?? {}) as {
      cancelledProofsByLocalField?: Record<string, number>;
      cancelledSuccessions?: YearEndCommitResult['cancelledSuccessions'];
    };

    const send = async (
      key: string,
      ref: string,
      deliver: () => Promise<unknown>,
    ) => {
      try {
        if (!(await this.claimNotice(year.year_id, key))) return;
        await deliver();
        counts.sent += 1;
      } catch (err) {
        failures.push({ ref, reason: errorMessage(err) });
      }
    };

    await send('closing_delivered', 'notice:closing_delivered', () =>
      this.monthlyReports.sendClosingDeliveredNotice(year.year_id),
    );

    for (const [localFieldId, count] of Object.entries(
      commitDetails.cancelledProofsByLocalField ?? {},
    )) {
      await send(
        `insurance_proofs:lf${localFieldId}`,
        `notice:insurance_proofs:${localFieldId}`,
        () =>
          this.notifications.sendToGlobalRole(
            [...LOCAL_FIELD_ROLES],
            this.t('insurance_proofs_cancelled_title'),
            this.tCount('insurance_proofs_cancelled_body', count, {
              year: label,
            }),
            { type: 'year_end_insurance_proofs', yearId: String(year.year_id) },
            Number(localFieldId),
            'admin:year_end_insurance_proofs_cancelled',
          ),
      );
    }

    for (const plan of commitDetails.cancelledSuccessions ?? []) {
      const data = {
        type: 'year_end_succession_cancelled',
        yearId: String(year.year_id),
        successionId: plan.succession_id,
        sectionId: String(plan.club_section_id),
      };
      await send(
        `succession:${plan.succession_id}`,
        `notice:succession:${plan.succession_id}`,
        async () => {
          await this.notifications.sendToGlobalRole(
            [...LOCAL_FIELD_ROLES],
            this.t('succession_cancelled_title'),
            this.t('succession_cancelled_body', { year: label }),
            data,
            plan.local_field_id,
            'admin:year_end_succession_cancelled',
          );
          await this.notifications.sendToSectionRole(
            plan.club_section_id,
            [...CLUB_BOARD_ROLES],
            this.t('succession_cancelled_title'),
            this.t('succession_cancelled_body', { year: label }),
            data,
            'admin:year_end_succession_cancelled',
          );
        },
      );
    }

    await send('closed_summary', 'notice:closed_summary', () =>
      this.notifications.sendToGlobalRole(
        [GlobalRole.SUPER_ADMIN, GlobalRole.ADMIN],
        this.t('closed_title', { year: label }),
        this.t('closed_body', { year: label }),
        { type: 'year_end_closed', yearId: String(year.year_id) },
        undefined,
        'admin:year_end_closed',
      ),
    );

    return { counts, failures };
  }

  // ========================================
  // LEFTOVERS (retried by ref after the closing)
  // ========================================

  /**
   * Items that failed in a completed closing (a report that would not
   * generate, a section, a club) are retried by ref on the daily runs of the
   * following days. Returns how many were fixed.
   */
  async retryLeftovers(now: Date = new Date()): Promise<number> {
    const since = new Date(
      now.getTime() - LEFTOVER_RETRY_DAYS * 24 * 60 * 60 * 1000,
    );
    const closures = await this.prisma.year_end_closures.findMany({
      where: { status: 'completed', finished_at: { gte: since } },
      select: { year_id: true, steps: true },
    });
    let fixed = 0;
    for (const closure of closures) {
      const steps = readSteps(closure.steps);
      const pending = steps.filter(
        (step) => step.failures.length > 0 && step.key !== 'notices',
      );
      if (pending.length === 0) continue;
      const year = await this.prisma.ecclesiastical_years.findUnique({
        where: { year_id: closure.year_id },
        select: { year_id: true, start_date: true, end_date: true },
      });
      if (!year) continue;
      for (const step of pending) {
        const remaining: YearEndStepFailure[] = [];
        for (const failure of step.failures) {
          try {
            await this.retryRef(year, step.key, failure.ref);
            fixed += 1;
            step.counts.retried_ok = (step.counts.retried_ok ?? 0) + 1;
          } catch (err) {
            remaining.push({ ref: failure.ref, reason: errorMessage(err) });
          }
        }
        step.failures = remaining;
      }
      await this.saveSteps(closure.year_id, steps);
    }
    return fixed;
  }

  private async retryRef(
    year: YearBounds,
    key: YearEndStepKey,
    ref: string,
  ): Promise<void> {
    const closing = closingMonth(year);
    const parts = ref.split(':');
    if (key === 'member_of_month' && parts[0] === 'section') {
      await this.memberOfMonth.runEvaluation(
        Number(parts[1]),
        closing.month,
        closing.year,
        { source: 'year_end' },
      );
      return;
    }
    if (key === 'monthly_reports' && parts.length === 3) {
      const [enrollmentId, reportYear, reportMonth] = parts;
      const report = await this.monthlyReports.getOrCreateDraft(
        enrollmentId,
        Number(reportMonth),
        Number(reportYear),
      );
      if (report.status === 'draft' || report.status === 'generated') {
        await this.deliverReport(report);
      }
      return;
    }
    if (key === 'periodic_reports' && parts[0] === 'annual') {
      await this.annualReports.freezeSectionYear(
        Number(parts[1]),
        year.year_id,
      );
      return;
    }
    if (key === 'periodic_reports' && parts[0] === 'quarterly') {
      await this.quarterlyReports.freezeSectionQuarter(
        Number(parts[1]),
        year.year_id,
        Number(parts[2]),
      );
      return;
    }
    if (key === 'finance_period' && parts[0] === 'club') {
      await this.financePeriod.closeMonthForClub(
        Number(parts[1]),
        closing.year,
        closing.month,
      );
      return;
    }
    throw new Error(`Unknown year-end leftover ${key}/${ref}`);
  }

  // ========================================
  // ADVANCE NOTICES (30 and 7 days before E)
  // ========================================

  /**
   * 30 and 7 days before E: tells each local field what is still open and
   * will be archived at the closing (folders not evaluated, insurance proofs
   * not reviewed, enrollments and investitures not resolved). 30 days before,
   * the super admin is told when the year starting at E + 1 does not exist.
   * Each notice goes once per year and window.
   */
  async sendAdvanceNotices(now: Date = new Date()): Promise<number> {
    const today = ecclesiasticalToday(now);
    const horizon = new Date(
      today.getTime() + ADVANCE_NOTICE_DAYS * 24 * 60 * 60 * 1000,
    );
    const years = await this.prisma.ecclesiastical_years.findMany({
      where: { end_date: { gte: today, lte: horizon } },
      select: { year_id: true, start_date: true, end_date: true },
    });
    let sent = 0;
    for (const year of years) {
      const daysLeft = daysUntilYearEnd(year, now);
      const window = daysLeft <= LAST_NOTICE_DAYS ? 'd7' : 'd30';
      const label = ecclesiasticalYearName(year);
      const date = formatDate(year.end_date);

      const nextYear = await this.prisma.ecclesiastical_years.findFirst({
        where: {
          start_date: { lte: dayAfterYear(year) },
          end_date: { gte: dayAfterYear(year) },
        },
        select: { year_id: true },
      });
      if (
        !nextYear &&
        (await this.claimNotice(year.year_id, 'missing_next_year'))
      ) {
        await this.notifications.sendToGlobalRole(
          [GlobalRole.SUPER_ADMIN],
          this.t('missing_next_year_title'),
          this.t('missing_next_year_body', {
            year: label,
            date,
            next: formatDate(dayAfterYear(year)),
          }),
          { type: 'year_end_missing_next_year', yearId: String(year.year_id) },
          undefined,
          'admin:year_end_missing_next_year',
        );
        sent += 1;
      }

      const pending = await this.pendingByLocalField(year.year_id);
      for (const [localFieldId, items] of pending) {
        const lines = (
          [
            ['item_enrollments', items.enrollments],
            ['item_folders', items.folders],
            ['item_insurance_proofs', items.insurance_proofs],
            ['item_investitures', items.investitures],
          ] as const
        )
          .filter(([, count]) => count > 0)
          .map(([key, count]) => this.tCount(key, count));
        if (lines.length === 0) continue;
        if (
          !(await this.claimNotice(year.year_id, `${window}:lf${localFieldId}`))
        ) {
          continue;
        }
        await this.notifications.sendToGlobalRole(
          [...LOCAL_FIELD_ROLES],
          this.t(daysLeft === 1 ? 'advance_title_one' : 'advance_title', {
            days: daysLeft,
            year: label,
          }),
          this.t('advance_body', {
            year: label,
            date,
            items: lines.join('; '),
          }),
          {
            type: 'year_end_advance',
            yearId: String(year.year_id),
            window,
          },
          localFieldId,
          'admin:year_end_advance_notice',
        );
        sent += 1;
      }
    }
    return sent;
  }

  /** What the closing will archive, per local field. */
  async pendingByLocalField(yearId: number): Promise<
    Map<
      number,
      {
        enrollments: number;
        folders: number;
        insurance_proofs: number;
        investitures: number;
      }
    >
  > {
    const result = new Map<
      number,
      {
        enrollments: number;
        folders: number;
        insurance_proofs: number;
        investitures: number;
      }
    >();
    const bump = (
      localFieldId: number | undefined,
      key: 'enrollments' | 'folders' | 'insurance_proofs' | 'investitures',
    ) => {
      if (localFieldId === undefined) return;
      const row = result.get(localFieldId) ?? {
        enrollments: 0,
        folders: 0,
        insurance_proofs: 0,
        investitures: 0,
      };
      row[key] += 1;
      result.set(localFieldId, row);
    };

    const enrollments = await this.prisma.club_enrollments.findMany({
      where: { ecclesiastical_year_id: yearId },
      select: { club_enrollment_id: true, club_section_id: true, status: true },
    });
    const sectionByEnrollment = new Map(
      enrollments.map((row) => [row.club_enrollment_id, row.club_section_id]),
    );
    const folders =
      enrollments.length > 0
        ? await this.prisma.annual_folders.findMany({
            where: {
              club_enrollment_id: { in: [...sectionByEnrollment.keys()] },
              status: { in: UNEVALUATED_FOLDER_STATUSES },
            },
            select: { club_enrollment_id: true },
          })
        : [];
    const investitures =
      await this.prisma.investiture_authorization_people.findMany({
        where: {
          status: 'PENDING',
          request: { ecclesiastical_year_id: yearId },
        },
        select: { request: { select: { club_section_id: true } } },
      });
    const sectionIds = [
      ...new Set([
        ...enrollments.map((row) => row.club_section_id),
        ...investitures.map((row) => row.request.club_section_id),
      ]),
    ];
    const localFieldBySection = await this.localFieldBySection(sectionIds);

    for (const row of enrollments) {
      if (row.status === 'pending_validation') {
        bump(localFieldBySection.get(row.club_section_id), 'enrollments');
      }
    }
    for (const folder of folders) {
      const sectionId = sectionByEnrollment.get(folder.club_enrollment_id);
      if (sectionId !== undefined) {
        bump(localFieldBySection.get(sectionId), 'folders');
      }
    }
    for (const person of investitures) {
      bump(
        localFieldBySection.get(person.request.club_section_id),
        'investitures',
      );
    }

    const cycles = await this.prisma.insurance_cycle_configs.findMany({
      where: { ecclesiastical_year_id: yearId },
      select: { insurance_cycle_config_id: true },
    });
    if (cycles.length > 0) {
      const proofs = await this.prisma.field_payment_orders.findMany({
        where: {
          purpose: 'INSURANCE',
          status: 'PROOF_SUBMITTED',
          insurance_cycle_config_id: {
            in: cycles.map((cycle) => cycle.insurance_cycle_config_id),
          },
        },
        select: { local_field_id: true },
      });
      for (const order of proofs)
        bump(order.local_field_id, 'insurance_proofs');
    }
    return result;
  }

  // ========================================
  // HELPERS
  // ========================================

  private async startClosure(yearId: number, now: Date): Promise<ClosureRow> {
    const existing = await this.prisma.year_end_closures.findUnique({
      where: { year_id: yearId },
      select: { year_id: true, status: true, steps: true },
    });
    if (existing) {
      if (existing.status === 'failed') {
        await this.prisma.year_end_closures.update({
          where: { year_id: yearId },
          data: { status: 'running' },
        });
      }
      return existing;
    }
    try {
      return await this.prisma.year_end_closures.create({
        data: {
          year_id: yearId,
          status: 'running',
          actor_kind: 'system',
          started_at: now,
          steps: initialSteps() as unknown as Prisma.InputJsonValue,
        },
        select: { year_id: true, status: true, steps: true },
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        return this.prisma.year_end_closures.findUniqueOrThrow({
          where: { year_id: yearId },
          select: { year_id: true, status: true, steps: true },
        });
      }
      throw err;
    }
  }

  private async saveSteps(
    yearId: number,
    steps: YearEndStepState[],
  ): Promise<void> {
    await this.prisma.year_end_closures.update({
      where: { year_id: yearId },
      data: { steps: steps as unknown as Prisma.InputJsonValue },
    });
  }

  /** Hierarchy snapshot of every open folder of the year (A2). */
  private async snapshotFolderContexts(
    yearId: number,
    now: Date,
  ): Promise<Map<string, string | null>> {
    const contexts = new Map<string, string | null>();
    const enrollments = await this.prisma.club_enrollments.findMany({
      where: { ecclesiastical_year_id: yearId },
      select: { club_enrollment_id: true },
    });
    if (enrollments.length === 0) return contexts;
    const folders = await this.prisma.annual_folders.findMany({
      where: {
        club_enrollment_id: {
          in: enrollments.map((row) => row.club_enrollment_id),
        },
        status: { not: 'closed' },
        hierarchy_context_id: null,
      },
      select: {
        annual_folder_id: true,
        club_enrollment: {
          select: { club_section: { select: { main_club_id: true } } },
        },
      },
    });
    for (const folder of folders) {
      const clubId = folder.club_enrollment?.club_section?.main_club_id ?? null;
      if (!this.hierarchy || clubId == null) {
        contexts.set(folder.annual_folder_id, null);
        continue;
      }
      const snapshot = await this.hierarchy
        .snapshotForClub(clubId, now)
        .catch((err: unknown) => {
          this.logger.warn(
            `Unable to persist hierarchy snapshot for annual folder ${folder.annual_folder_id}: ${errorMessage(err)}`,
          );
          return null;
        });
      contexts.set(
        folder.annual_folder_id,
        snapshot?.hierarchy_context_id ?? null,
      );
    }
    return contexts;
  }

  private async invalidateCaches(userIds: string[]): Promise<void> {
    try {
      await this.catalogCache.invalidateMany([
        CATALOG_CACHE_KEYS.ECCLESIASTICAL_YEARS,
        CATALOG_CACHE_KEYS.ECCLESIASTICAL_YEARS_CURRENT,
      ]);
      await this.catalogCache.bumpEpoch(CLASSES_CACHE_NAMESPACE);
    } catch (err) {
      this.logger.warn(
        `Catalog cache invalidation failed: ${errorMessage(err)}`,
      );
    }
    this.ecclesiasticalYears.invalidateCurrentYearCache();
    for (const userId of userIds) {
      await this.authorizationContext
        .invalidateUserAuthorizationCache(userId)
        .catch((err: unknown) =>
          this.logger.warn(
            `Authorization cache invalidation failed for ${userId}: ${errorMessage(err)}`,
          ),
        );
    }
  }

  private async localFieldBySection(
    sectionIds: number[],
  ): Promise<Map<number, number>> {
    if (sectionIds.length === 0) return new Map();
    const sections = await this.prisma.club_sections.findMany({
      where: { club_section_id: { in: sectionIds } },
      select: {
        club_section_id: true,
        clubs: { select: { local_field_id: true } },
      },
    });
    const map = new Map<number, number>();
    for (const section of sections) {
      if (section.clubs)
        map.set(section.club_section_id, section.clubs.local_field_id);
    }
    return map;
  }

  /** True the first time a notice key is claimed for the year. */
  private async claimNotice(yearId: number, key: string): Promise<boolean> {
    try {
      await this.prisma.audit_logs.create({
        data: {
          entity_type: YEAR_END_AUDIT_ENTITY,
          entity_id: String(yearId),
          action: 'YEAR_END_NOTICE_SENT',
          actor_kind: 'system',
          summary: `Aviso de cierre de año enviado (${key})`,
          event_key: `year_end:${yearId}:notice:${key}`,
        },
      });
      return true;
    } catch (err) {
      if (isUniqueViolation(err)) return false;
      throw err;
    }
  }

  private t(key: string, args?: Record<string, unknown>): string {
    return this.i18n.translate(`notifications.notifications.year_end.${key}`, {
      lang: NOTICE_LANG,
      args,
    });
  }

  /** Singular text for exactly one («1 carpeta», never «1 carpetas»). */
  private tCount(
    key: string,
    count: number,
    args: Record<string, unknown> = {},
  ): string {
    return this.t(count === 1 ? `${key}_one` : key, { ...args, count });
  }

  private pause(): Promise<void> {
    if (this.retryDelayMs <= 0) return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, this.retryDelayMs));
  }
}

export function initialSteps(): YearEndStepState[] {
  return YEAR_END_STEP_KEYS.map((key) => ({
    key,
    status: 'pending',
    attempts: 0,
    counts: {},
    failures: [],
    finished_at: null,
  }));
}

/** Steps stored in a closure row, completed with any missing key. */
export function readSteps(value: Prisma.JsonValue): YearEndStepState[] {
  const stored = Array.isArray(value)
    ? (value as unknown as YearEndStepState[])
    : [];
  return YEAR_END_STEP_KEYS.map(
    (key) =>
      stored.find((step) => step?.key === key) ?? {
        key,
        status: 'pending',
        attempts: 0,
        counts: {},
        failures: [],
        finished_at: null,
      },
  );
}

/** Totals of the "Previous closings" list. */
export function totalsOf(steps: YearEndStepState[]): Record<string, number> {
  const counts = (key: YearEndStepKey) =>
    steps.find((step) => step.key === key)?.counts ?? {};
  const monthly = counts('monthly_reports');
  const commit = counts('commit');
  return {
    enrollments: commit.enrollments ?? 0,
    folders: commit.folders ?? 0,
    reports_delivered: monthly.delivered ?? 0,
    undelivered: monthly.closed_undelivered ?? 0,
  };
}

function commitOutcome(result: YearEndCommitResult): YearEndStepOutcome {
  return {
    counts: result.counts,
    failures: [],
    details: {
      nextYearId: result.nextYearId,
      cancelledProofsByLocalField: result.cancelledProofsByLocalField,
      cancelledSuccessions: result.cancelledSuccessions,
    },
  };
}

function markDone(
  step: YearEndStepState,
  outcome: YearEndStepOutcome,
  now: Date,
): void {
  step.status = 'done';
  step.failures = outcome.failures;
  step.finished_at = new Date(
    Math.max(now.getTime(), Date.now()),
  ).toISOString();
  if (outcome.details) step.details = outcome.details;
}

function addCounts(step: YearEndStepState, counts: Record<string, number>) {
  for (const [key, value] of Object.entries(counts)) {
    step.counts[key] = (step.counts[key] ?? 0) + value;
  }
}

function closingMonth(year: Pick<YearBounds, 'end_date'>): {
  year: number;
  month: number;
} {
  return {
    year: year.end_date.getUTCFullYear(),
    month: year.end_date.getUTCMonth() + 1,
  };
}

function formatDate(date: Date): string {
  return new Intl.DateTimeFormat(NOTICE_LANG, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

function isUniqueViolation(err: unknown): boolean {
  return (
    (err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === 'P2002') ||
    (typeof err === 'object' &&
      err !== null &&
      (err as { code?: string }).code === 'P2002')
  );
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
