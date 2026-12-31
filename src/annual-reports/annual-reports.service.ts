import { Injectable, Logger, Optional } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { FinanceAggregationService } from '../finances/finance-aggregation.service';
import {
  AppBadRequestException,
  AppForbiddenException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import {
  clubRoleReportSectionLimit,
  isCoordinatorOnlyForPeriodicReports,
} from '../common/authorization/periodic-reports-access';
import {
  buildReportClubWhere,
  periodicReportSectionFilter,
  periodicScopeSectionIds,
  resolvePeriodicReportVisibilityScopeForActor,
  type ReportVisibilityFilters,
} from '../reports/report-visibility-scope';
import {
  PeriodicReportDataService,
  type PeriodicActivityItem,
  type PeriodicFinanceMonth,
  type PeriodicSectionInfo,
} from '../reports/periodic-report-data.service';
import {
  REPORT_SECTION_SELECT,
  withSectionShape,
} from '../reports/periodic-report-section';
import { resolveHistoryLowerBound } from '../reports/periodic-report-history';
import { loadOwedMonths, owesPeriod } from '../reports/operating-sections';
import type { MonthlyTextEntry } from '../reports/periodic-monthly-data';
import {
  addDaysUtc,
  ecclesiasticalYearPeriod,
  isPastGrace,
  reportsToday,
  type YearMonth,
} from '../reports/periodic-report-period';
import { formatYearLabel } from './year-label';
import type { PeriodicReportStatus } from '../quarterly-reports/quarterly-reports.service';

// ============================================================
// Shape of the computed_data JSON column
// ============================================================

/**
 * Figures that used to be typed by hand, now computed from the SUBMITTED
 * monthly reports of the ecclesiastical year (the report's section).
 * Everything but `camporees_attended` is null when no monthly report of the
 * year was submitted (the PDF prints "—").
 */
export interface AnnualMonthlyData {
  /** Distinct months of the year with a submitted monthly report. */
  months_submitted: number;
  /** Those months, oldest first. */
  months_covered: YearMonth[];
  /** Sum over the submitted months. */
  planning_meetings: number | null;
  parent_meetings: number | null;
  /** Sum of `baptized_this_month`. */
  baptized_this_year: number | null;
  /** Value of the latest submitted month. */
  total_baptized: number | null;
  /** No monthly source: always null for now (the PDF prints a dash). */
  annual_achievements_description: MonthlyTextEntry[] | null;
  /** One entry per submitted month with text, oldest first. */
  community_service_description: MonthlyTextEntry[] | null;
  /** No monthly source: always null for now (the PDF prints a dash). */
  all_investitures_completed: boolean | null;
  /** Distinct camporees (registered/approved, starting in the year); not monthly data. */
  camporees_attended: number;
}

export interface AnnualComputedData {
  /** The section the report belongs to; `name` is its club type name. */
  section: PeriodicSectionInfo;
  ecclesiastical_year_id: number;
  year_label: string;
  /** Months of the year that apply to the section (the rest are "not applicable"). */
  months_applicable: YearMonth[];
  /** Distinct people with a club assignment that overlapped the year. */
  member_count: number;
  /** Distinct months with a monthly report that is not a draft. */
  months_reported: number;
  /** Board roles held at any time during the year. */
  directiva: {
    role: string;
    user_id: string;
    name: string;
    gender: string | null;
  }[];
  /** Distinct people holding each role in the section during the year. */
  staff: { counselors: number; instructors: number };
  honors: {
    started: number;
    completed: number;
  };
  activities: {
    /** Always `items.length`. */
    total: number;
    /** Own and club-wide activities dated in the year, by date then name. Absent in older stored reports. */
    items: PeriodicActivityItem[];
  };
  finances: {
    /** Cash on hand at the start of the year (closing balance minus the year's net). */
    opening_balance: number;
    income: number;
    expenses: number;
    /** Net of the year (income - expenses). */
    balance: number;
    /** Cash on hand: all-time cumulative net up to the end of the year. */
    total_balance: number;
    transactions: number;
    /** One entry per month of the year. Absent in older stored reports. */
    months: PeriodicFinanceMonth[];
  };
  missionary: {
    /** Same value as `monthly_data.baptized_this_year`. */
    baptized_total: number | null;
  };
  top_achievers: { user_id: string; name: string; honors_count: number }[];
  monthly_data: AnnualMonthlyData;
}

@Injectable()
export class AnnualReportsService {
  private readonly logger = new Logger(AnnualReportsService.name);
  private readonly financeAggregation: FinanceAggregationService;
  private readonly data: PeriodicReportDataService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly authorizationContext: AuthorizationContextService,
    @Optional()
    financeAggregation?: FinanceAggregationService,
    @Optional()
    data?: PeriodicReportDataService,
  ) {
    this.financeAggregation =
      financeAggregation ?? new FinanceAggregationService(prisma);
    this.data =
      data ?? new PeriodicReportDataService(prisma, this.financeAggregation);
  }

  // ========================================
  // GET OR CREATE DRAFT
  // ========================================

  async getOrCreateDraft(sectionId: number, ecclesiasticalYearId: number) {
    const section = await this.data.getSection(
      sectionId,
      ErrorCode.ANNUAL_REPORT_SECTION_NOT_FOUND,
    );
    await this.validateEcclesiasticalYearExists(ecclesiasticalYearId);
    const key = {
      club_section_id_ecclesiastical_year_id: {
        club_section_id: sectionId,
        ecclesiastical_year_id: ecclesiasticalYearId,
      },
    };

    const existing = await this.prisma.annual_reports.findUnique({
      where: key,
    });

    if (existing) return existing;

    try {
      return await this.prisma.annual_reports.create({
        // club_id is derived: the section never changes club.
        data: {
          club_id: section.club_id,
          club_section_id: sectionId,
          ecclesiastical_year_id: ecclesiasticalYearId,
          status: 'draft',
        },
      });
    } catch (error) {
      // Two generate requests for the same year: the loser reads the winner's row.
      if ((error as { code?: string }).code !== 'P2002') throw error;
      return this.prisma.annual_reports.findUniqueOrThrow({ where: key });
    }
  }

  // ========================================
  // GENERATE ON DEMAND
  // ========================================

  /**
   * Creates the annual report for the section/ecclesiastical year when it does
   * not exist. A draft is recomputed live; when the year ended more than the
   * grace period ago the draft is frozen (finalized, `finalized_by` null). A
   * finalized report is returned untouched. Same shape as `getReport`.
   * Callers must have checked section visibility first.
   */
  async generateOnDemand(sectionId: number, ecclesiasticalYearId: number) {
    const eccYear =
      await this.validateEcclesiasticalYearExists(ecclesiasticalYearId);

    // The year must have started (Mexico City civil day); nothing to report before.
    const today = reportsToday();
    if (eccYear.start_date.getTime() > today.getTime()) {
      throw new AppBadRequestException(ErrorCode.REPORT_PERIOD_IN_FUTURE);
    }

    const report = await this.getOrCreateDraft(sectionId, ecclesiasticalYearId);

    if (report.status === 'draft') {
      const graceDays = await this.data.getFreezeGraceDays();
      if (isPastGrace(eccYear.end_date, today, graceDays)) {
        await this.freezeReport(report.annual_report_id);
      } else {
        await this.refreshDraft(report.annual_report_id);
      }
    }

    return this.loadReport(report.annual_report_id);
  }

  // ========================================
  // COMPUTE (build computed_data from the full ecclesiastical year)
  // ========================================

  async computeData(
    sectionId: number,
    ecclesiasticalYearId: number,
  ): Promise<AnnualComputedData> {
    const eccYear =
      await this.validateEcclesiasticalYearExists(ecclesiasticalYearId);

    // The year's own months (DATE columns are UTC midnights), so the finance
    // range covers exactly the ecclesiastical year, whatever its calendar span.
    const period = ecclesiasticalYearPeriod(eccYear);
    const base = await this.data.compute(sectionId, period);
    const monthly = base.monthly;
    const monthsReported = await this.data.countReportedMonths(
      base.sectionIds,
      period,
    );

    const achievers = new Map<
      string,
      { user_id: string; name: string; honors_count: number }
    >();
    for (const h of base.honors) {
      if (!h.validate) continue;
      const entry = achievers.get(h.user_id) ?? {
        user_id: h.user_id,
        name: [h.users.name, h.users.paternal_last_name]
          .filter(Boolean)
          .join(' '),
        honors_count: 0,
      };
      entry.honors_count += 1;
      achievers.set(h.user_id, entry);
    }
    const topAchievers = Array.from(achievers.values())
      .sort((a, b) => b.honors_count - a.honors_count)
      .slice(0, 10);

    return {
      section: base.section,
      ecclesiastical_year_id: ecclesiasticalYearId,
      year_label: formatYearLabel(
        eccYear.start_date.getUTCFullYear(),
        eccYear.end_date.getUTCFullYear(),
      ),
      months_applicable: base.monthsApplicable,
      member_count: base.memberCount,
      months_reported: monthsReported,
      directiva: base.directiva,
      staff: base.staff,
      honors: {
        started: base.honors.length,
        completed: base.honors.filter((h) => h.validate).length,
      },
      activities: {
        total: base.activities.length,
        items: base.activities,
      },
      finances: {
        opening_balance: base.openingBalance,
        income: base.finance.income,
        expenses: base.finance.expenses,
        balance: base.finance.net,
        total_balance: base.finance.balance,
        transactions: base.finance.movements,
        months: base.financeMonths,
      },
      missionary: { baptized_total: monthly.baptized },
      top_achievers: topAchievers,
      monthly_data: {
        months_submitted: monthly.months_submitted,
        months_covered: monthly.months_covered,
        planning_meetings: monthly.planning_meetings,
        parent_meetings: monthly.parent_meetings,
        baptized_this_year: monthly.baptized,
        total_baptized: monthly.total_baptized,
        annual_achievements_description: null,
        community_service_description: monthly.community_service_description,
        all_investitures_completed: null,
        camporees_attended: base.camporeesAttended,
      },
    };
  }

  // ========================================
  // LIFECYCLE: refresh (draft), freeze, regenerate
  // ========================================

  /**
   * Recomputes a draft and stores the result. The write is conditional on the
   * row still being a draft, so a concurrent freeze is never overwritten.
   * Non-drafts are left alone.
   */
  async refreshDraft(reportId: number): Promise<void> {
    const report = await this.prisma.annual_reports.findUnique({
      where: { annual_report_id: reportId },
      select: {
        club_section_id: true,
        ecclesiastical_year_id: true,
        status: true,
      },
    });
    if (!report) {
      throw new AppNotFoundException(ErrorCode.ANNUAL_REPORT_NOT_FOUND);
    }
    if (report.status !== 'draft') return;

    const computed = await this.computeData(
      report.club_section_id,
      report.ecclesiastical_year_id,
    );
    await this.prisma.annual_reports.updateMany({
      where: { annual_report_id: reportId, status: 'draft' },
      data: {
        computed_data: computed as unknown as Prisma.InputJsonValue,
        auto_generated_at: new Date(),
      },
    });
  }

  /**
   * Freezes a draft: computes the snapshot and marks it finalized with
   * `finalized_by` null (automatic). Idempotent and conditional on
   * `status = 'draft'`. Returns whether this call froze it.
   */
  async freezeReport(reportId: number): Promise<boolean> {
    const report = await this.prisma.annual_reports.findUnique({
      where: { annual_report_id: reportId },
      select: {
        club_section_id: true,
        ecclesiastical_year_id: true,
        status: true,
      },
    });
    if (!report) {
      throw new AppNotFoundException(ErrorCode.ANNUAL_REPORT_NOT_FOUND);
    }
    if (report.status !== 'draft') return false;

    const computed = await this.computeData(
      report.club_section_id,
      report.ecclesiastical_year_id,
    );
    const now = new Date();
    const result = await this.prisma.annual_reports.updateMany({
      where: { annual_report_id: reportId, status: 'draft' },
      data: {
        computed_data: computed as unknown as Prisma.InputJsonValue,
        auto_generated_at: now,
        status: 'finalized',
        finalized_at: now,
        finalized_by: null,
      },
    });
    return result.count > 0;
  }

  /**
   * Support escape hatch (global admins only, enforced by the controller):
   * recomputes the report and keeps its status, finalized included. The write
   * is conditional on the status read, with one retry when it changed
   * concurrently. Stamps who recalculated it and when.
   */
  async regenerate(reportId: number, actorUserId: string) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const report = await this.prisma.annual_reports.findUnique({
        where: { annual_report_id: reportId },
      });
      if (!report) {
        throw new AppNotFoundException(ErrorCode.ANNUAL_REPORT_NOT_FOUND);
      }

      const computed = await this.computeData(
        report.club_section_id,
        report.ecclesiastical_year_id,
      );
      const now = new Date();
      const result = await this.prisma.annual_reports.updateMany({
        where: { annual_report_id: reportId, status: report.status },
        data: {
          computed_data: computed as unknown as Prisma.InputJsonValue,
          auto_generated_at: now,
          recalculated_at: now,
          recalculated_by: actorUserId,
        },
      });
      if (result.count > 0) break;
    }
    return this.loadReport(reportId);
  }

  // ========================================
  // CATCH-UP FREEZE (called daily by the cron)
  // ========================================

  /**
   * Freezes the annual report of every section that owes one (it owes one of
   * the year's months, `loadOwedMonths`) for every ecclesiastical year whose `end_date` is more than `graceDays`
   * days ago and that has no finalized report yet. Years are the ecclesiastical ones (they need not
   * match calendar years); history older than the previous ecclesiastical
   * year is not regenerated. Every draft of a year still in progress (or
   * within grace) is recomputed, so reads never have to write. Idempotent.
   */
  async freezeDueReports(
    graceDays: number,
    now: Date = new Date(),
  ): Promise<{
    success: number;
    skipped: number;
    errors: number;
    refreshed: number;
  }> {
    const result = { success: 0, skipped: 0, errors: 0, refreshed: 0 };
    const today = reportsToday(now);

    const lowerBound = await resolveHistoryLowerBound(this.prisma, today);
    if (!lowerBound) return result;

    await this.refreshOpenDrafts(addDaysUtc(today, -graceDays), result);

    const years = await this.prisma.ecclesiastical_years.findMany({
      where: {
        start_date: { gte: lowerBound },
        end_date: { lt: addDaysUtc(today, -graceDays) },
      },
      orderBy: { start_date: 'asc' },
      select: { year_id: true, start_date: true, end_date: true },
    });
    if (years.length === 0) return result;

    await this.freezeYears(years, result);
    return result;
  }

  /**
   * Year-end closing: freezes the year's annual report for every section that
   * owes it, without waiting for the grace period, and then any other draft
   * of the year. Idempotent: finalized reports are skipped. Failures carry a
   * ref (`annual:{sectionId}`) for `freezeSectionYear`.
   */
  async freezeYearReports(year: {
    year_id: number;
    start_date: Date;
    end_date: Date;
  }): Promise<{
    success: number;
    skipped: number;
    errors: number;
    failures: { ref: string; reason: string }[];
  }> {
    const result = {
      success: 0,
      skipped: 0,
      errors: 0,
      failures: [] as { ref: string; reason: string }[],
    };
    await this.freezeYears([year], result);
    const drafts = await this.prisma.annual_reports.findMany({
      where: { ecclesiastical_year_id: year.year_id, status: 'draft' },
      select: { annual_report_id: true, club_section_id: true },
    });
    for (const draft of drafts) {
      try {
        if (await this.freezeReport(draft.annual_report_id)) {
          result.success += 1;
        }
      } catch (err) {
        result.errors += 1;
        result.failures.push({
          ref: `annual:${draft.club_section_id}`,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return result;
  }

  /** Freezes one section's annual report (the year-end closing retries by ref). */
  async freezeSectionYear(
    sectionId: number,
    ecclesiasticalYearId: number,
  ): Promise<boolean> {
    const report = await this.getOrCreateDraft(sectionId, ecclesiasticalYearId);
    return this.freezeReport(report.annual_report_id);
  }

  private async freezeYears(
    years: { year_id: number; start_date: Date; end_date: Date }[],
    result: {
      success: number;
      skipped: number;
      errors: number;
      failures?: { ref: string; reason: string }[];
    },
  ): Promise<void> {
    const sections = await this.prisma.club_sections.findMany({
      where: { main_club_id: { not: null }, clubs: { active: true } },
      select: {
        club_section_id: true,
        active: true,
        created_at: true,
        club_types: { select: { name: true } },
        clubs: { select: { name: true } },
      },
    });
    const finalized = await this.prisma.annual_reports.findMany({
      where: {
        status: 'finalized',
        ecclesiastical_year_id: { in: years.map((y) => y.year_id) },
      },
      select: { club_section_id: true, ecclesiastical_year_id: true },
    });
    const done = new Set(
      finalized.map((r) => `${r.club_section_id}:${r.ecclesiastical_year_id}`),
    );

    const periods = years.map((year) => ({
      year,
      period: ecclesiasticalYearPeriod(year),
    }));
    const owed = await loadOwedMonths(
      this.prisma,
      sections,
      periods.flatMap(({ period }) => period.months),
    );

    for (const { year, period } of periods) {
      for (const section of sections) {
        const sectionId = section.club_section_id;
        if (done.has(`${sectionId}:${year.year_id}`)) {
          result.skipped += 1;
          continue;
        }
        // Same universe as the monthly delivery: the year is owed when the
        // section owes at least one of its months.
        if (!owesPeriod(owed.get(sectionId), period.months)) {
          result.skipped += 1;
          continue;
        }
        try {
          const report = await this.getOrCreateDraft(sectionId, year.year_id);
          const frozen = await this.freezeReport(report.annual_report_id);
          if (frozen) {
            result.success += 1;
            this.logger.log(
              `Froze annual report for section ${sectionId} (${section.clubs?.name} / ${section.club_types?.name}, year ${year.year_id})`,
            );
          } else {
            result.skipped += 1;
          }
        } catch (err) {
          result.errors += 1;
          result.failures?.push({
            ref: `annual:${sectionId}`,
            reason: err instanceof Error ? err.message : String(err),
          });
          this.logger.error(
            `Failed to freeze annual report for section ${sectionId} (year ${year.year_id}): ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }
  }

  // ========================================
  // GET SINGLE
  // ========================================

  /** Recomputes the drafts of the years that are not due to freeze yet. */
  private async refreshOpenDrafts(
    freezeCutoff: Date,
    result: { errors: number; refreshed: number },
  ): Promise<void> {
    const drafts = await this.prisma.annual_reports.findMany({
      where: {
        status: 'draft',
        ecclesiastical_year: { end_date: { gte: freezeCutoff } },
      },
      select: { annual_report_id: true },
    });
    for (const draft of drafts) {
      try {
        await this.refreshDraft(draft.annual_report_id);
        result.refreshed += 1;
      } catch (err) {
        result.errors += 1;
        this.logger.error(
          `Failed to refresh annual draft ${draft.annual_report_id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  /**
   * Read only: a draft answers its last stored computation (the nightly cron
   * and "generate" recompute it); a finalized one is the snapshot.
   */
  async getReport(reportId: number) {
    return this.loadReport(reportId);
  }

  /**
   * Live figures for the PDF of a draft that was never computed, without
   * storing them. Null when the stored computation can be used.
   */
  async computedDataForPdf(
    reportId: number,
  ): Promise<AnnualComputedData | null> {
    const report = await this.prisma.annual_reports.findUnique({
      where: { annual_report_id: reportId },
      select: {
        club_section_id: true,
        ecclesiastical_year_id: true,
        status: true,
        computed_data: true,
      },
    });
    if (!report || report.status !== 'draft' || report.computed_data) {
      return null;
    }
    return this.computeData(
      report.club_section_id,
      report.ecclesiastical_year_id,
    );
  }

  private async loadReport(reportId: number) {
    const report = await this.prisma.annual_reports.findUnique({
      where: { annual_report_id: reportId },
      include: {
        club: {
          include: {
            churches: { select: { name: true } },
            districts: { select: { name: true } },
          },
        },
        club_section: { select: REPORT_SECTION_SELECT },
        ecclesiastical_year: true,
        finalized_by_user: {
          select: { user_id: true, name: true, paternal_last_name: true },
        },
        recalculated_by_user: {
          select: { user_id: true, name: true, paternal_last_name: true },
        },
      },
    });

    if (!report) {
      throw new AppNotFoundException(ErrorCode.ANNUAL_REPORT_NOT_FOUND);
    }

    return withSectionShape(report);
  }

  // ========================================
  // LIST FOR ADMIN
  // ========================================

  async listForAdmin(
    userId: string,
    filters: {
      divisionId?: number;
      unionId?: number;
      localFieldId?: number;
      clubId?: number;
      clubSectionId?: number;
      ecclesiasticalYearId?: number;
      status?: PeriodicReportStatus;
      page?: number;
      limit?: number;
    },
  ) {
    const { clubWhere, sectionIds } = await this.actorReportScope(userId, {
      divisionId: filters.divisionId,
      unionId: filters.unionId,
      localFieldId: filters.localFieldId,
    });
    const sectionFilter = periodicReportSectionFilter(
      sectionIds,
      filters.clubSectionId,
    );

    const page = filters.page ?? 1;
    const limit = Math.min(filters.limit ?? 25, 100);
    const skip = (page - 1) * limit;

    const where: Prisma.annual_reportsWhereInput = {
      ...(filters.clubId !== undefined && { club_id: filters.clubId }),
      ...(sectionFilter !== undefined && { club_section_id: sectionFilter }),
      ...(filters.ecclesiasticalYearId !== undefined && {
        ecclesiastical_year_id: filters.ecclesiasticalYearId,
      }),
      ...(filters.status && { status: filters.status }),
      ...(Object.keys(clubWhere).length > 0 && { club: clubWhere }),
    };

    const [total, items] = await Promise.all([
      this.prisma.annual_reports.count({ where }),
      this.prisma.annual_reports.findMany({
        where,
        skip,
        take: limit,
        orderBy: { ecclesiastical_year_id: 'desc' },
        include: {
          club: { select: { club_id: true, name: true } },
          club_section: { select: REPORT_SECTION_SELECT },
          ecclesiastical_year: {
            select: { year_id: true, start_date: true, end_date: true },
          },
          finalized_by_user: {
            select: { user_id: true, name: true, paternal_last_name: true },
          },
        },
      }),
    ]);

    return { total, page, limit, items: items.map(withSectionShape) };
  }

  // ========================================
  // ACTOR VISIBILITY
  // ========================================

  /**
   * Territory for territorial roles; the sections of their current
   * assignments for a club role (`sectionIds`). Coordinators (coordinator-only
   * actors) are denied with PERIODIC_REPORTS_FORBIDDEN: quarterly and annual
   * reports are not for them.
   */
  private async actorReportScope(
    userId: string,
    filters: ReportVisibilityFilters = {},
  ): Promise<{
    clubWhere: Prisma.clubsWhereInput;
    sectionIds: number[] | undefined;
  }> {
    const resolved =
      await this.authorizationContext.resolveUserAuthorization(userId);
    const reportScope = resolvePeriodicReportVisibilityScopeForActor(
      resolved,
      filters,
    );
    return {
      clubWhere: buildReportClubWhere(reportScope),
      sectionIds: periodicScopeSectionIds(reportScope),
    };
  }

  /**
   * Club routes: coordinators are denied like on the admin routes. Returns the
   * sections of the club the actor is limited to (a club role: the sections
   * of their current assignments), or `undefined` for no limit (territorial
   * roles and the district pastor, `pastorDistrictGrant`).
   */
  async assertPeriodicReportsAccess(
    userId: string,
    options: { pastorDistrictGrant?: boolean } = {},
  ): Promise<number[] | undefined> {
    const resolved =
      await this.authorizationContext.resolveUserAuthorization(userId);
    if (isCoordinatorOnlyForPeriodicReports(resolved)) {
      throw new AppForbiddenException(ErrorCode.PERIODIC_REPORTS_FORBIDDEN);
    }
    if (options.pastorDistrictGrant === true) return undefined;
    return clubRoleReportSectionLimit(resolved);
  }

  /**
   * Every admin route that takes a report id calls this first. A report that
   * does not exist and one outside the actor's visibility (club scope, or a
   * section where a club role holds no assignment) both answer 404, so ids
   * outside the scope cannot be probed.
   */
  async assertReportVisibleToActor(
    userId: string,
    reportId: number,
  ): Promise<void> {
    const { clubWhere, sectionIds } = await this.actorReportScope(userId);
    const sectionFilter = periodicReportSectionFilter(sectionIds);
    const report = await this.prisma.annual_reports.findFirst({
      where: {
        annual_report_id: reportId,
        ...(sectionFilter !== undefined && { club_section_id: sectionFilter }),
        ...(Object.keys(clubWhere).length > 0 && { club: clubWhere }),
      },
      select: { annual_report_id: true },
    });

    if (!report) {
      throw new AppNotFoundException(ErrorCode.ANNUAL_REPORT_NOT_FOUND);
    }
  }

  /**
   * Admin routes that act on a section (no report id yet) call this first. A
   * missing or inactive section answers 404; an existing section outside the
   * actor's scope (its club, or a section a club role does not hold) 403.
   */
  async assertSectionVisibleToActor(
    userId: string,
    sectionId: number,
  ): Promise<void> {
    const { clubWhere, sectionIds } = await this.actorReportScope(userId);

    const section = await this.prisma.club_sections.findUnique({
      where: { club_section_id: sectionId },
      select: { club_section_id: true, active: true, main_club_id: true },
    });

    if (!section || !section.active || section.main_club_id === null) {
      throw new AppNotFoundException(ErrorCode.ANNUAL_REPORT_SECTION_NOT_FOUND);
    }

    if (sectionIds !== undefined && !sectionIds.includes(sectionId)) {
      throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
    }

    if (Object.keys(clubWhere).length === 0) return;

    const visible = await this.prisma.clubs.findFirst({
      where: { club_id: section.main_club_id, ...clubWhere },
      select: { club_id: true },
    });

    if (!visible) {
      throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
    }
  }

  /**
   * Club routes: the report must belong to the club in the path, and to one
   * of the sections the actor is limited to when they are (404 otherwise).
   */
  async assertReportBelongsToClub(
    clubId: number,
    reportId: number,
    sectionLimit?: number[],
  ): Promise<void> {
    const sectionFilter = periodicReportSectionFilter(sectionLimit);
    const report = await this.prisma.annual_reports.findFirst({
      where: {
        annual_report_id: reportId,
        club_id: clubId,
        ...(sectionFilter !== undefined && { club_section_id: sectionFilter }),
      },
      select: { annual_report_id: true },
    });

    if (!report) {
      throw new AppNotFoundException(ErrorCode.ANNUAL_REPORT_NOT_FOUND);
    }
  }

  // ========================================
  // LIST FOR CLUB (user-facing)
  // ========================================

  /**
   * One row per section of the club and ecclesiastical year. `sectionId`
   * narrows to one section; `sectionLimit` (club roles) restricts to the
   * sections the actor holds.
   */
  async listForClub(
    clubId: number,
    options: { sectionId?: number; sectionLimit?: number[] } = {},
  ) {
    await this.validateClubExists(clubId);
    const sectionFilter = periodicReportSectionFilter(
      options.sectionLimit,
      options.sectionId,
    );

    const reports = await this.prisma.annual_reports.findMany({
      where: {
        club_id: clubId,
        ...(sectionFilter !== undefined && { club_section_id: sectionFilter }),
      },
      orderBy: [{ ecclesiastical_year_id: 'desc' }, { club_section_id: 'asc' }],
      include: {
        club_section: { select: REPORT_SECTION_SELECT },
        ecclesiastical_year: {
          select: { year_id: true, start_date: true, end_date: true },
        },
        finalized_by_user: {
          select: { user_id: true, name: true, paternal_last_name: true },
        },
      },
    });
    return reports.map(withSectionShape);
  }

  // ========================================
  // PRIVATE HELPERS
  // ========================================

  private async validateClubExists(clubId: number) {
    const club = await this.prisma.clubs.findUnique({
      where: { club_id: clubId },
    });
    if (!club) {
      throw new AppNotFoundException(ErrorCode.ANNUAL_REPORT_CLUB_NOT_FOUND);
    }
    return club;
  }

  private async validateEcclesiasticalYearExists(yearId: number) {
    const year = await this.prisma.ecclesiastical_years.findUnique({
      where: { year_id: yearId },
    });
    if (!year) {
      throw new AppNotFoundException(ErrorCode.ANNUAL_REPORT_YEAR_NOT_FOUND);
    }
    return year;
  }
}
