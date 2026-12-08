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
  sectionOwesPeriodicReport,
  type PeriodicActivityItem,
  type PeriodicFinanceMonth,
  type PeriodicSectionInfo,
} from '../reports/periodic-report-data.service';
import {
  REPORT_SECTION_SELECT,
  withSectionShape,
} from '../reports/periodic-report-section';
import { resolveHistoryLowerBound } from '../reports/periodic-report-history';
import type { MonthlyTextEntry } from '../reports/periodic-monthly-data';
import {
  isPastGrace,
  quarterOf,
  quarterPeriod,
  reportsToday,
  type YearMonth,
} from '../reports/periodic-report-period';

// ============================================================
// Shape of the computed_data JSON column
// ============================================================

/**
 * Figures that used to be typed by hand, now computed from the SUBMITTED
 * monthly reports of the quarter (the report's section). Everything but
 * `camporees_attended` is null when no monthly report of the quarter was
 * submitted (the PDF prints "—").
 */
export interface QuarterlyMonthlyData {
  /** Distinct months of the quarter with a submitted monthly report. */
  months_submitted: number;
  /** Those months, oldest first. */
  months_covered: YearMonth[];
  /** Sum over the submitted months. */
  planning_meetings: number | null;
  parent_meetings: number | null;
  youth_council_attendance: number | null;
  church_board_attendance: number | null;
  /** Value of the latest submitted month. */
  soul_target: number | null;
  /** Sum of `baptized_this_month`. */
  baptized_this_quarter: number | null;
  /** One entry per submitted month with text, oldest first. */
  club_participation_description: MonthlyTextEntry[] | null;
  community_service_description: MonthlyTextEntry[] | null;
  /** true if any submitted month has true; false if none; null without months. */
  certificates_delivered: boolean | null;
  /** Distinct camporees (registered/approved, starting in the quarter); not monthly data. */
  camporees_attended: number;
}

export interface QuarterlyComputedData {
  /** The section the report belongs to; `name` is its club type name. */
  section: PeriodicSectionInfo;
  quarter_label: string;
  year: number;
  quarter: number;
  months_in_quarter: number[];
  /** Months of the quarter that apply to the section (the rest are "not applicable"). */
  months_applicable: YearMonth[];
  /** Distinct people with a club assignment that overlapped the quarter. */
  member_count: number;
  /** Board roles held at any time during the quarter. */
  directiva: {
    role: string;
    user_id: string;
    name: string;
    gender: string | null;
  }[];
  /** Distinct people holding each role in the section during the quarter. */
  staff: { counselors: number; instructors: number };
  honors: {
    started: number;
    completed: number;
  };
  activities: {
    /** Always `items.length`. */
    total: number;
    /** Own and club-wide activities dated in the quarter, by date then name. Absent in older stored reports. */
    items: PeriodicActivityItem[];
  };
  finances: {
    /** Cash on hand at the start of the quarter (closing balance minus the quarter's net). */
    opening_balance: number;
    income: number;
    expenses: number;
    /** Net of the quarter (income - expenses). */
    balance: number;
    /** Cash on hand: all-time cumulative net up to the end of the quarter. */
    total_balance: number;
    transactions: number;
    /** One entry per month of the quarter. Absent in older stored reports. */
    months: PeriodicFinanceMonth[];
  };
  missionary: {
    /** Same value as `monthly_data.baptized_this_quarter`. */
    baptized_this_quarter: number | null;
  };
  monthly_data: QuarterlyMonthlyData;
}

export type PeriodicReportStatus = 'draft' | 'finalized';

@Injectable()
export class QuarterlyReportsService {
  private readonly logger = new Logger(QuarterlyReportsService.name);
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

  async getOrCreateDraft(sectionId: number, year: number, quarter: number) {
    this.validateQuarterYear(quarter, year);
    const section = await this.data.getSection(
      sectionId,
      ErrorCode.QUARTERLY_REPORT_SECTION_NOT_FOUND,
    );
    const key = {
      club_section_id_year_quarter: {
        club_section_id: sectionId,
        year,
        quarter,
      },
    };

    const existing = await this.prisma.quarterly_reports.findUnique({
      where: key,
    });

    if (existing) return existing;

    try {
      return await this.prisma.quarterly_reports.create({
        // club_id is derived: the section never changes club.
        data: {
          club_id: section.club_id,
          club_section_id: sectionId,
          year,
          quarter,
          status: 'draft',
        },
      });
    } catch (error) {
      // Two generate requests for the same period: the loser reads the winner's row.
      if ((error as { code?: string }).code !== 'P2002') throw error;
      return this.prisma.quarterly_reports.findUniqueOrThrow({ where: key });
    }
  }

  // ========================================
  // GENERATE ON DEMAND
  // ========================================

  /**
   * Creates the quarterly report for the section/period when it does not exist.
   * A draft is recomputed live; when the quarter ended more than the grace
   * period ago the draft is frozen (finalized, `finalized_by` null). A
   * finalized report is returned untouched. Same shape as `getReport`.
   * Callers must have checked section visibility first.
   */
  async generateOnDemand(sectionId: number, year: number, quarter: number) {
    this.validateQuarterYear(quarter, year);
    this.assertQuarterStarted(year, quarter);

    const report = await this.getOrCreateDraft(sectionId, year, quarter);

    if (report.status === 'draft') {
      const graceDays = await this.data.getFreezeGraceDays();
      const { endDate } = quarterPeriod(year, quarter);
      if (isPastGrace(endDate, reportsToday(), graceDays)) {
        await this.freezeReport(report.quarterly_report_id);
      } else {
        await this.refreshDraft(report.quarterly_report_id);
      }
    }

    return this.loadReport(report.quarterly_report_id);
  }

  // ========================================
  // COMPUTE (build computed_data)
  // ========================================

  async computeData(
    sectionId: number,
    year: number,
    quarter: number,
  ): Promise<QuarterlyComputedData> {
    this.validateQuarterYear(quarter, year);

    const period = quarterPeriod(year, quarter);
    const base = await this.data.compute(sectionId, period);
    const monthly = base.monthly;

    return {
      section: base.section,
      months_applicable: base.monthsApplicable,
      quarter_label: `Q${quarter} ${year}`,
      year,
      quarter,
      months_in_quarter: period.months.map((m) => m.month),
      member_count: base.memberCount,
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
      missionary: { baptized_this_quarter: monthly.baptized },
      monthly_data: {
        months_submitted: monthly.months_submitted,
        months_covered: monthly.months_covered,
        planning_meetings: monthly.planning_meetings,
        parent_meetings: monthly.parent_meetings,
        youth_council_attendance: monthly.youth_council_attendance,
        church_board_attendance: monthly.church_board_attendance,
        soul_target: monthly.soul_target,
        baptized_this_quarter: monthly.baptized,
        club_participation_description: monthly.club_participation_description,
        community_service_description: monthly.community_service_description,
        certificates_delivered: monthly.certificates_delivered,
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
    const report = await this.prisma.quarterly_reports.findUnique({
      where: { quarterly_report_id: reportId },
      select: {
        club_section_id: true,
        year: true,
        quarter: true,
        status: true,
      },
    });
    if (!report) {
      throw new AppNotFoundException(ErrorCode.QUARTERLY_REPORT_NOT_FOUND);
    }
    if (report.status !== 'draft') return;

    const computed = await this.computeData(
      report.club_section_id,
      report.year,
      report.quarter,
    );
    await this.prisma.quarterly_reports.updateMany({
      where: { quarterly_report_id: reportId, status: 'draft' },
      data: {
        computed_data: computed as unknown as Prisma.InputJsonValue,
        auto_generated_at: new Date(),
      },
    });
  }

  /**
   * Freezes a draft: computes the snapshot and marks it finalized with
   * `finalized_by` null (automatic). Idempotent and conditional on
   * `status = 'draft'`: a report that is already finalized, or frozen by a
   * concurrent run, is not touched. Returns whether this call froze it.
   */
  async freezeReport(reportId: number): Promise<boolean> {
    const report = await this.prisma.quarterly_reports.findUnique({
      where: { quarterly_report_id: reportId },
      select: {
        club_section_id: true,
        year: true,
        quarter: true,
        status: true,
      },
    });
    if (!report) {
      throw new AppNotFoundException(ErrorCode.QUARTERLY_REPORT_NOT_FOUND);
    }
    if (report.status !== 'draft') return false;

    const computed = await this.computeData(
      report.club_section_id,
      report.year,
      report.quarter,
    );
    const now = new Date();
    const result = await this.prisma.quarterly_reports.updateMany({
      where: { quarterly_report_id: reportId, status: 'draft' },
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
   * concurrently (draft frozen meanwhile).
   */
  async regenerate(reportId: number) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const report = await this.prisma.quarterly_reports.findUnique({
        where: { quarterly_report_id: reportId },
      });
      if (!report) {
        throw new AppNotFoundException(ErrorCode.QUARTERLY_REPORT_NOT_FOUND);
      }

      const computed = await this.computeData(
        report.club_section_id,
        report.year,
        report.quarter,
      );
      const result = await this.prisma.quarterly_reports.updateMany({
        where: { quarterly_report_id: reportId, status: report.status },
        data: {
          computed_data: computed as unknown as Prisma.InputJsonValue,
          auto_generated_at: new Date(),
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
   * Freezes every quarterly report whose quarter ended more than `graceDays`
   * days ago and is not finalized yet, for every section that owes one (it
   * has an applicable month in the quarter and is active or has monthly
   * reports in it). Covers the
   * quarters from the start of the previous ecclesiastical year up to the
   * latest one past grace. Idempotent: finalized reports are skipped.
   */
  async freezeDueReports(
    graceDays: number,
    now: Date = new Date(),
  ): Promise<{ success: number; skipped: number; errors: number }> {
    const result = { success: 0, skipped: 0, errors: 0 };
    const today = reportsToday(now);

    const lowerBound = await resolveHistoryLowerBound(this.prisma, today);
    if (!lowerBound) return result;

    const quarters: { year: number; quarter: number }[] = [];
    let { year, quarter } = quarterOf(lowerBound);
    for (;;) {
      if (
        !isPastGrace(quarterPeriod(year, quarter).endDate, today, graceDays)
      ) {
        break;
      }
      quarters.push({ year, quarter });
      quarter += 1;
      if (quarter > 4) {
        quarter = 1;
        year += 1;
      }
    }
    if (quarters.length === 0) return result;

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
    const finalized = await this.prisma.quarterly_reports.findMany({
      where: { status: 'finalized', OR: quarters },
      select: { club_section_id: true, year: true, quarter: true },
    });
    const done = new Set(
      finalized.map((r) => `${r.club_section_id}:${r.year}:${r.quarter}`),
    );

    for (const target of quarters) {
      const period = quarterPeriod(target.year, target.quarter);
      const reportedBySection =
        await this.data.getReportedMonthKeysBySection(period);
      for (const section of sections) {
        const sectionId = section.club_section_id;
        if (done.has(`${sectionId}:${target.year}:${target.quarter}`)) {
          result.skipped += 1;
          continue;
        }
        // Nothing to report: no applicable month, or an inactive section
        // that did not work in the quarter.
        if (
          !sectionOwesPeriodicReport(
            section,
            period.months,
            reportedBySection.get(sectionId) ?? new Set<string>(),
          )
        ) {
          result.skipped += 1;
          continue;
        }
        try {
          const report = await this.getOrCreateDraft(
            sectionId,
            target.year,
            target.quarter,
          );
          const frozen = await this.freezeReport(report.quarterly_report_id);
          if (frozen) {
            result.success += 1;
            this.logger.log(
              `Froze quarterly report for section ${sectionId} (${section.clubs?.name} / ${section.club_types?.name}, ${target.year} Q${target.quarter})`,
            );
          } else {
            result.skipped += 1;
          }
        } catch (err) {
          result.errors += 1;
          this.logger.error(
            `Failed to freeze quarterly report for section ${sectionId} (${target.year} Q${target.quarter}): ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }

    return result;
  }

  // ========================================
  // GET SINGLE
  // ========================================

  /** A draft is recomputed first, so the answer is live; a finalized one is the snapshot. */
  async getReport(reportId: number) {
    await this.refreshDraft(reportId);
    return this.loadReport(reportId);
  }

  private async loadReport(reportId: number) {
    const report = await this.prisma.quarterly_reports.findUnique({
      where: { quarterly_report_id: reportId },
      include: {
        club: {
          include: {
            churches: { select: { name: true } },
            districts: { select: { name: true } },
          },
        },
        club_section: { select: REPORT_SECTION_SELECT },
        finalized_by_user: {
          select: { user_id: true, name: true, paternal_last_name: true },
        },
      },
    });

    if (!report) {
      throw new AppNotFoundException(ErrorCode.QUARTERLY_REPORT_NOT_FOUND);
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
      year?: number;
      quarter?: number;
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

    const where: Prisma.quarterly_reportsWhereInput = {
      ...(filters.clubId !== undefined && { club_id: filters.clubId }),
      ...(sectionFilter !== undefined && { club_section_id: sectionFilter }),
      ...(filters.year !== undefined && { year: filters.year }),
      ...(filters.quarter !== undefined && { quarter: filters.quarter }),
      ...(filters.status && { status: filters.status }),
      ...(Object.keys(clubWhere).length > 0 && { club: clubWhere }),
    };

    const [total, items] = await Promise.all([
      this.prisma.quarterly_reports.count({ where }),
      this.prisma.quarterly_reports.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ year: 'desc' }, { quarter: 'desc' }],
        include: {
          club: { select: { club_id: true, name: true } },
          club_section: { select: REPORT_SECTION_SELECT },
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
    const report = await this.prisma.quarterly_reports.findFirst({
      where: {
        quarterly_report_id: reportId,
        ...(sectionFilter !== undefined && { club_section_id: sectionFilter }),
        ...(Object.keys(clubWhere).length > 0 && { club: clubWhere }),
      },
      select: { quarterly_report_id: true },
    });

    if (!report) {
      throw new AppNotFoundException(ErrorCode.QUARTERLY_REPORT_NOT_FOUND);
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
      throw new AppNotFoundException(
        ErrorCode.QUARTERLY_REPORT_SECTION_NOT_FOUND,
      );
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
    const report = await this.prisma.quarterly_reports.findFirst({
      where: {
        quarterly_report_id: reportId,
        club_id: clubId,
        ...(sectionFilter !== undefined && { club_section_id: sectionFilter }),
      },
      select: { quarterly_report_id: true },
    });

    if (!report) {
      throw new AppNotFoundException(ErrorCode.QUARTERLY_REPORT_NOT_FOUND);
    }
  }

  // ========================================
  // LIST FOR CLUB (user-facing)
  // ========================================

  /**
   * One row per section of the club and quarter. `sectionId` narrows to one
   * section; `sectionLimit` (club roles) restricts to the sections the actor
   * holds.
   */
  async listForClub(
    clubId: number,
    options: {
      year?: number;
      sectionId?: number;
      sectionLimit?: number[];
    } = {},
  ) {
    await this.validateClubExists(clubId);
    const sectionFilter = periodicReportSectionFilter(
      options.sectionLimit,
      options.sectionId,
    );

    const reports = await this.prisma.quarterly_reports.findMany({
      where: {
        club_id: clubId,
        ...(sectionFilter !== undefined && { club_section_id: sectionFilter }),
        ...(options.year !== undefined && { year: options.year }),
      },
      orderBy: [
        { year: 'desc' },
        { quarter: 'desc' },
        { club_section_id: 'asc' },
      ],
      include: {
        club_section: { select: REPORT_SECTION_SELECT },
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

  /** A quarter that starts after today (Mexico City civil day) has no data yet. */
  private assertQuarterStarted(year: number, quarter: number) {
    const quarterStart = new Date(Date.UTC(year, (quarter - 1) * 3, 1));
    if (quarterStart.getTime() > reportsToday().getTime()) {
      throw new AppBadRequestException(ErrorCode.REPORT_PERIOD_IN_FUTURE);
    }
  }

  private validateQuarterYear(quarter: number, year: number) {
    if (quarter < 1 || quarter > 4) {
      throw new AppBadRequestException(
        ErrorCode.QUARTERLY_REPORT_INVALID_QUARTER,
      );
    }
    if (year < 2020 || year > 2100) {
      throw new AppBadRequestException(ErrorCode.QUARTERLY_REPORT_INVALID_YEAR);
    }
  }

  private async validateClubExists(clubId: number) {
    const club = await this.prisma.clubs.findUnique({
      where: { club_id: clubId },
    });
    if (!club) {
      throw new AppNotFoundException(ErrorCode.QUARTERLY_REPORT_CLUB_NOT_FOUND);
    }
    return club;
  }
}
