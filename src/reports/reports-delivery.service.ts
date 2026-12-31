import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  AppBadRequestException,
  AppForbiddenException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import { CoordinationService } from '../coordination/coordination.service';
import {
  clubRoleReportSectionLimit,
  isCoordinatorOnlyForPeriodicReports,
} from '../common/authorization/periodic-reports-access';
import { ecclesiasticalYearName } from '../common/services/ecclesiastical-year.service';
import { QuarterlyReportsService } from '../quarterly-reports/quarterly-reports.service';
import { AnnualReportsService } from '../annual-reports/annual-reports.service';
import {
  resolveReportVisibilityScopeForActor,
  type ReportVisibilityScope,
} from './report-visibility-scope';
import {
  clubTypeSlug,
  parseScopeParam,
  resolveReportTerritoryScope,
  territoryChildRef,
  territorySectionRefs,
  TERRITORY_SECTION_SELECT,
  type ResolvedTerritoryScope,
  type TerritoryChildLevel,
  type TerritorySectionRow,
} from './report-territory-scope';
import { PeriodicReportDataService } from './periodic-report-data.service';
import {
  enrollmentOwesMonths,
  owedMonthsOf,
  OWING_ENROLLMENT_STATUSES,
} from './operating-sections';
import {
  ecclesiasticalQuarterOf,
  ecclesiasticalQuarterPeriod,
  ecclesiasticalYearPeriod,
  quarterLabel,
  reportsToday,
  type ReportPeriod,
  type YearMonth,
} from './periodic-report-period';
import {
  buildMonthlyDeliveryRow,
  countsInMonthlyTotals,
  isYearClosed,
  type MonthlyRowState,
  type MonthlySnapshotFigures,
  loadMonthlyCutDay,
  monthlyCutAt,
  resolveMonthlyState,
  type MonthlyCaptureKind,
  type MonthlyDeliveryState,
  type MonthlyLateReason,
} from './monthly-delivery-state';

export type DeliveryKind = 'monthly' | 'quarterly' | 'annual';

export interface DeliveryQuery {
  kind: DeliveryKind;
  year?: number;
  month?: number;
  ecclesiastical_year_id?: number;
  quarter?: number;
  scope?: string;
  club_type_id?: number;
}

export interface DeliveryListQuery extends DeliveryQuery {
  view?: 'all' | 'attention';
  page?: number;
  limit?: number;
}

export interface MonthlyCounts {
  expected: number;
  delivered_with_data: number;
  delivered_empty: number;
  late: number;
  capture_with_data: number;
  capture_empty: number;
  not_opened: number;
  generated_early: number;
  /** Enrollments never validated: closed with the year, not owed. */
  closed_undelivered: number;
}

export interface PeriodicCounts {
  owed: number;
  complete: number;
  incomplete: number;
  not_generated: number;
  running: number;
  closed: number;
}

/** Sections above this count are refused by "Generate the missing ones". */
export const GENERATE_MISSING_MAX_SECTIONS = 500;
const GENERATE_MISSING_BATCH = 10;

type YearRow = {
  year_id: number;
  start_date: Date;
  end_date: Date;
  active: boolean;
};

const YEAR_SELECT = {
  year_id: true,
  start_date: true,
  end_date: true,
  active: true,
} as const;

interface PeriodicRowState {
  section: TerritorySectionRow;
  report: {
    report_id: number;
    status: string;
    auto_generated_at: Date | null;
    finalized_at: Date | null;
    recalculated_at: Date | null;
  } | null;
  months_total: number;
  months_elapsed: number;
  months_submitted: number;
  months_late: YearMonth[];
  months_in_capture: YearMonth[];
  months: {
    year: number;
    month: number;
    state: MonthlyDeliveryState | 'not_started';
    capture_kind: MonthlyCaptureKind | null;
    late_reason: MonthlyLateReason | null;
    delivered_at: Date | null;
    days_late: number;
    cut_at: Date;
    monthly_report_id: string | null;
    status: string | null;
    has_club_data: boolean;
  }[];
}

interface MonthlyContext {
  kind: 'monthly';
  year: YearRow;
  calendarYear: number;
  month: number;
  cutAt: Date;
  atYearClose: boolean;
}

interface PeriodicContext {
  kind: 'quarterly' | 'annual';
  year: YearRow;
  quarter: number | null;
  period: ReportPeriod;
  atYearClose: boolean;
  cutDay: number;
  closesAt: Date;
}

function monthKey(year: number, month: number): string {
  return `${year}-${month}`;
}

function ymd(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function emptyMonthlyCounts(): MonthlyCounts {
  return {
    expected: 0,
    delivered_with_data: 0,
    delivered_empty: 0,
    late: 0,
    capture_with_data: 0,
    capture_empty: 0,
    not_opened: 0,
    generated_early: 0,
    closed_undelivered: 0,
  };
}

function emptyPeriodicCounts(): PeriodicCounts {
  return {
    owed: 0,
    complete: 0,
    incomplete: 0,
    not_generated: 0,
    running: 0,
    closed: 0,
  };
}

function countMonthly(rows: MonthlyRowState[]): MonthlyCounts {
  const counts = emptyMonthlyCounts();
  for (const row of rows) {
    if (row.state === 'closed_undelivered') {
      counts.closed_undelivered += 1;
      continue;
    }
    if (!countsInMonthlyTotals(row)) continue;
    counts.expected += 1;
    if (row.state === 'delivered') counts.delivered_with_data += 1;
    else if (row.state === 'empty') counts.delivered_empty += 1;
    else if (row.state === 'late') counts.late += 1;
    else if (row.capture_kind === 'with_data') counts.capture_with_data += 1;
    else if (row.capture_kind === 'empty') counts.capture_empty += 1;
    else if (row.capture_kind === 'not_opened') counts.not_opened += 1;
    else if (row.capture_kind === 'generated') counts.generated_early += 1;
  }
  return counts;
}

function countPeriodic(rows: PeriodicRowState[]): PeriodicCounts {
  const counts = emptyPeriodicCounts();
  for (const row of rows) {
    counts.owed += 1;
    if (row.months_late.length > 0) counts.incomplete += 1;
    else counts.complete += 1;
    if (!row.report) counts.not_generated += 1;
    else if (row.report.status === 'finalized') counts.closed += 1;
    else counts.running += 1;
  }
  return counts;
}

/** "Por atender" order: late (most days first), delivered empty, not opened, empty draft. */
function monthlyAttentionRank(row: MonthlyRowState): number | null {
  // Same universe as the totals, so the list matches the count above it.
  if (!countsInMonthlyTotals(row)) return null;
  if (row.state === 'late') return 0;
  if (row.state === 'empty') return 1;
  if (row.capture_kind === 'not_opened') return 2;
  if (row.capture_kind === 'empty') return 3;
  return null;
}

function sectionName(section: TerritorySectionRow): string[] {
  return [
    section.clubs?.local_fields?.name ?? '',
    section.clubs?.name ?? '',
    section.club_types?.name ?? '',
  ];
}

function byTerritoryName(
  a: { section: TerritorySectionRow },
  b: { section: TerritorySectionRow },
): number {
  const left = sectionName(a.section);
  const right = sectionName(b.section);
  for (let i = 0; i < left.length; i += 1) {
    const diff = left[i].localeCompare(right[i], 'es');
    if (diff !== 0) return diff;
  }
  return a.section.club_section_id - b.section.club_section_id;
}

/**
 * Delivery of monthly, quarterly and annual reports by period and territory:
 * the summary field, the drill-down by child territory and the list of
 * sections that owe the period. Read-only except `generateMissing`.
 *
 * Scope: the actor's report visibility (`resolveReportVisibilityScopeForActor`)
 * narrowed by `scope`; coordinators see their assigned sections and never the
 * quarterly or annual reports (403 PERIODIC_REPORTS_FORBIDDEN).
 */
@Injectable()
export class ReportsDeliveryService {
  private readonly logger = new Logger(ReportsDeliveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly authorizationContext: AuthorizationContextService,
    private readonly coordinationService: CoordinationService,
    private readonly periodicData: PeriodicReportDataService,
    private readonly quarterlyReports: QuarterlyReportsService,
    private readonly annualReports: AnnualReportsService,
  ) {}

  // ============================================================
  // Summary
  // ============================================================

  async getSummary(userId: string, query: DeliveryQuery, now = new Date()) {
    const scope = await this.resolveScope(userId, query.kind, query.scope);

    if (query.kind === 'monthly') {
      const ctx = await this.resolveMonthlyContext(query);
      const rows = await this.loadMonthlyRows(
        scope,
        ctx,
        now,
        query.club_type_id,
      );
      const territory = await this.loadTerritorySections(scope);
      // A month closed undelivered keeps its own count, outside `expected`.
      const counted = rows.filter(
        (row) =>
          countsInMonthlyTotals(row) || row.state === 'closed_undelivered',
      );
      return {
        as_of: now.toISOString(),
        ecclesiastical_year: this.yearRef(ctx.year),
        period: this.monthlyPeriodRef(ctx, now),
        scope: this.scopeRef(scope, counted),
        totals: countMonthly(counted),
        children: this.groupChildren(
          counted,
          territory,
          scope.childLevel,
          (group) => countMonthly(group),
        ),
      };
    }

    const ctx = await this.resolvePeriodicContext(query, now);
    const rows = await this.loadPeriodicRows(
      scope,
      ctx,
      now,
      query.club_type_id,
    );
    const territory = await this.loadTerritorySections(scope);
    return {
      as_of: now.toISOString(),
      ecclesiastical_year: this.yearRef(ctx.year),
      period: this.periodicPeriodRef(ctx, rows, now),
      scope: this.scopeRef(scope, rows),
      totals: countPeriodic(rows),
      children: this.groupChildren(rows, territory, scope.childLevel, (group) =>
        countPeriodic(group),
      ),
    };
  }

  // ============================================================
  // Sections list
  // ============================================================

  async listSections(
    userId: string,
    query: DeliveryListQuery,
    now = new Date(),
  ) {
    const scope = await this.resolveScope(userId, query.kind, query.scope);
    const page = Math.max(query.page ?? 1, 1);
    const limit = Math.min(Math.max(query.limit ?? 25, 1), 100);

    if (query.kind === 'monthly') {
      const ctx = await this.resolveMonthlyContext(query);
      let rows = await this.loadMonthlyRows(
        scope,
        ctx,
        now,
        query.club_type_id,
      );
      if (query.view === 'attention') {
        rows = rows
          .filter((row) => monthlyAttentionRank(row) !== null)
          .sort(
            (a, b) =>
              monthlyAttentionRank(a)! - monthlyAttentionRank(b)! ||
              b.days_late - a.days_late ||
              byTerritoryName(a, b),
          );
      } else {
        rows.sort(byTerritoryName);
      }
      const pageRows = rows.slice((page - 1) * limit, page * limit);
      const figures = await this.loadSnapshotFigures(
        pageRows
          .map((row) => row.report?.monthly_report_id)
          .filter((id): id is string => id !== undefined),
      );
      return {
        total: rows.length,
        page,
        limit,
        items: pageRows.map((row) => this.monthlyRow(row, ctx, figures)),
      };
    }

    const ctx = await this.resolvePeriodicContext(query, now);
    let rows = await this.loadPeriodicRows(scope, ctx, now, query.club_type_id);
    if (query.view === 'attention') {
      rows = rows
        .filter((row) => !row.report || row.months_late.length > 0)
        .sort(
          (a, b) =>
            b.months_late.length - a.months_late.length ||
            Number(a.report !== null) - Number(b.report !== null) ||
            byTerritoryName(a, b),
        );
    } else {
      rows.sort(byTerritoryName);
    }
    const pageRows = rows.slice((page - 1) * limit, page * limit);
    const balances = await this.loadClosingBalances(
      ctx.kind,
      pageRows
        .map((row) => row.report?.report_id)
        .filter((id): id is number => id !== undefined),
    );
    return {
      total: rows.length,
      page,
      limit,
      items: pageRows.map((row) => this.periodicRow(row, ctx, balances)),
    };
  }

  // ============================================================
  // Periodic detail (read-only)
  // ============================================================

  async getPeriodicSection(
    userId: string,
    sectionId: number,
    query: {
      kind: 'quarterly' | 'annual';
      ecclesiastical_year_id?: number;
      quarter?: number;
    },
    now = new Date(),
  ) {
    const scope = await this.resolveScope(userId, query.kind);
    await this.assertSectionInScope(scope, sectionId);
    const ctx = await this.resolvePeriodicContext(query, now);
    const rows = await this.loadPeriodicRows(
      {
        ...scope,
        sectionWhere: {
          AND: [scope.sectionWhere, { club_section_id: sectionId }],
        },
      },
      ctx,
      now,
      undefined,
      { includeNotOwed: true },
    );
    const row = rows[0];
    if (!row) {
      throw new AppNotFoundException(
        ctx.kind === 'quarterly'
          ? ErrorCode.QUARTERLY_REPORT_SECTION_NOT_FOUND
          : ErrorCode.ANNUAL_REPORT_SECTION_NOT_FOUND,
      );
    }

    const balances = await this.loadClosingBalances(
      ctx.kind,
      row.report ? [row.report.report_id] : [],
    );
    let report: {
      report_id: number;
      status: string;
      computed_data: unknown;
    } | null = null;
    if (row.report) {
      const stored = await this.loadComputedData(
        ctx.kind,
        row.report.report_id,
      );
      const live =
        stored === null
          ? ctx.kind === 'quarterly'
            ? await this.quarterlyReports.computedDataForPdf(
                row.report.report_id,
              )
            : await this.annualReports.computedDataForPdf(row.report.report_id)
          : null;
      report = {
        report_id: row.report.report_id,
        status: row.report.status,
        computed_data: this.withoutPlaces(stored ?? live),
      };
    }

    return {
      row: this.periodicRow(row, ctx, balances),
      months: row.months,
      report,
    };
  }

  // ============================================================
  // Club detail (read-only)
  // ============================================================

  /**
   * Monthly delivery of a club's sections, per ecclesiastical year: the same
   * rows as the annual board (`loadPeriodicRows`), so a section only lists the
   * months it owes. Without `ecclesiastical_year_id`, every started year in
   * which a section of the club has an enrollment, newest first. Club route
   * access: coordinator-only actors are refused, a club role sees the sections
   * it holds, the district pastor every section.
   */
  async getClubDelivery(
    userId: string,
    clubId: number,
    query: { ecclesiastical_year_id?: number },
    options: { pastorDistrictGrant?: boolean } = {},
    now = new Date(),
  ) {
    const resolved =
      await this.authorizationContext.resolveUserAuthorization(userId);
    if (isCoordinatorOnlyForPeriodicReports(resolved)) {
      throw new AppForbiddenException(ErrorCode.PERIODIC_REPORTS_FORBIDDEN);
    }
    const sectionLimit =
      options.pastorDistrictGrant === true
        ? undefined
        : clubRoleReportSectionLimit(resolved);

    const club = await this.prisma.clubs.findUnique({
      where: { club_id: clubId },
      select: { club_id: true },
    });
    if (!club) throw new AppNotFoundException(ErrorCode.CLUB_NOT_FOUND);

    const years =
      query.ecclesiastical_year_id !== undefined
        ? [await this.resolvePeriodicYear(query.ecclesiastical_year_id, now)]
        : await this.prisma.ecclesiastical_years.findMany({
            where: {
              start_date: { lte: reportsToday(now) },
              club_enrollments: {
                some: { club_section: { main_club_id: clubId } },
              },
            },
            orderBy: { start_date: 'desc' },
            select: YEAR_SELECT,
          });

    const scope: ResolvedTerritoryScope = {
      level: 'club',
      id: clubId,
      name: null,
      path: [],
      childLevel: 'section',
      sectionWhere: {
        main_club_id: clubId,
        ...(sectionLimit !== undefined && {
          club_section_id: { in: sectionLimit },
        }),
      },
    };

    const result = await Promise.all(
      years.map(async (year) => {
        const ctx = await this.resolvePeriodicContext(
          { kind: 'annual', ecclesiastical_year_id: year.year_id },
          now,
        );
        const rows = await this.loadPeriodicRows(scope, ctx, now, undefined);
        rows.sort(
          (a, b) =>
            (a.section.club_type_id ?? 0) - (b.section.club_type_id ?? 0) ||
            a.section.club_section_id - b.section.club_section_id,
        );
        return {
          ecclesiastical_year: this.yearRef(ctx.year),
          sections: rows.map((row) => ({
            club_section_id: row.section.club_section_id,
            club_type: territorySectionRefs(row.section).club_type,
            months: row.months.map((m) => ({
              ...m,
              cut_at: m.cut_at.toISOString(),
              delivered_at: m.delivered_at?.toISOString() ?? null,
            })),
          })),
        };
      }),
    );

    return { club_id: clubId, as_of: now.toISOString(), years: result };
  }

  // ============================================================
  // Club list signal (batch)
  // ============================================================

  /**
   * The latest month of the year whose cut has passed and, per section, how
   * that month stands: the same states `loadPeriodicRows` gives (delivered,
   * empty, late, closed_undelivered) without building the twelve months of
   * every section. The calendar says which months have passed their cut; only
   * that month's `monthly_reports` are read, next to the enrollments of the
   * year, in a fixed number of queries whatever the number of sections. A
   * section that owes no such month is absent from `bySection`. The caller
   * checks report visibility and that the section's club is active (as the
   * delivery screens do); this method does not.
   *
   * `year` is the ecclesiastical year when the caller already resolved it
   * (the current one); without it, the year covering today.
   */
  async loadLatestCutMonthStates(
    sections: { club_section_id: number; created_at: Date | null }[],
    now = new Date(),
    year?: YearRow,
  ): Promise<{
    month: YearMonth | null;
    bySection: Map<number, { state: MonthlyDeliveryState; days_late: number }>;
  }> {
    const bySection = new Map<
      number,
      { state: MonthlyDeliveryState; days_late: number }
    >();
    if (sections.length === 0) return { month: null, bySection };

    const ids = sections.map((s) => s.club_section_id);
    const yearRow = year ?? (await this.resolvePeriodicYear(undefined, now));
    const [cutDay, enrollments] = await Promise.all([
      loadMonthlyCutDay(this.prisma),
      this.prisma.club_enrollments.findMany({
        where: {
          club_section_id: { in: ids },
          ecclesiastical_year_id: yearRow.year_id,
        },
        select: { club_section_id: true, status: true },
      }),
    ]);

    // A section with several enrollments in the year: the one that owes wins.
    const enrollmentBySection = new Map<number, string>();
    for (const enrollment of enrollments) {
      const current = enrollmentBySection.get(enrollment.club_section_id);
      if (current === undefined || !enrollmentOwesMonths(current)) {
        enrollmentBySection.set(enrollment.club_section_id, enrollment.status);
      }
    }

    const closingMonth = {
      year: yearRow.end_date.getUTCFullYear(),
      month: yearRow.end_date.getUTCMonth() + 1,
    };
    // Months of the year whose cut has passed, newest first.
    let candidates = ecclesiasticalYearPeriod(yearRow)
      .months.map((ym) => ({
        ...ym,
        cutAt: monthlyCutAt(
          ym.year,
          ym.month,
          cutDay,
          ym.year === closingMonth.year && ym.month === closingMonth.month
            ? yearRow
            : null,
        ),
      }))
      .filter((c) => c.cutAt.getTime() <= now.getTime())
      .sort((a, b) => b.year * 12 + b.month - (a.year * 12 + a.month));

    const yearClosed = isYearClosed(yearRow, now);
    // The newest month first; the older ones only when no section owes it.
    let batch = candidates.slice(0, 1);
    candidates = candidates.slice(1);
    while (batch.length > 0) {
      const reports = await this.prisma.monthly_reports.findMany({
        where: {
          club_enrollment: { club_section_id: { in: ids } },
          OR: batch.map(({ year: y, month }) => ({ year: y, month })),
        },
        select: {
          year: true,
          month: true,
          status: true,
          manual_data: { select: { manual_data_id: true } },
          club_enrollment: { select: { club_section_id: true, status: true } },
        },
      });
      for (const candidate of batch) {
        const key = monthKey(candidate.year, candidate.month);
        const reportOf = new Map<number, (typeof reports)[number]>();
        for (const report of reports) {
          if (monthKey(report.year, report.month) !== key) continue;
          const sectionId = report.club_enrollment.club_section_id;
          const existing = reportOf.get(sectionId);
          if (!existing || report.status === 'submitted') {
            reportOf.set(sectionId, report);
          }
        }
        for (const section of sections) {
          const sectionId = section.club_section_id;
          const raw = reportOf.get(sectionId);
          const enrollmentStatus = enrollmentBySection.get(sectionId) ?? null;
          const owed = owedMonthsOf([candidate], {
            createdAt: section.created_at,
            reported: new Set(raw ? [key] : []),
            operatesMonth: () => enrollmentOwesMonths(enrollmentStatus),
          });
          if (owed.length === 0) continue;
          const state = resolveMonthlyState({
            report: raw
              ? {
                  status: raw.status,
                  has_club_data: raw.manual_data !== null,
                }
              : null,
            enrollmentStatus: raw?.club_enrollment.status ?? enrollmentStatus,
            yearClosed,
            cutAt: candidate.cutAt,
            now,
          });
          bySection.set(sectionId, {
            state: state.state,
            days_late: state.days_late,
          });
        }
        if (bySection.size > 0) {
          return {
            month: { year: candidate.year, month: candidate.month },
            bySection,
          };
        }
      }
      batch = candidates;
      candidates = [];
    }
    return { month: null, bySection };
  }

  // ============================================================
  // Generate the missing ones
  // ============================================================

  async generateMissing(
    userId: string,
    body: {
      kind: 'quarterly' | 'annual';
      ecclesiastical_year_id: number;
      quarter?: number;
      scope?: string;
    },
    now = new Date(),
  ): Promise<{ created: number; skipped: number; failed: number }> {
    const scope = await this.resolveScope(userId, body.kind, body.scope);
    const ctx = await this.resolvePeriodicContext(body, now);
    if (ctx.period.startDate.getTime() > reportsToday(now).getTime()) {
      throw new AppBadRequestException(ErrorCode.REPORT_PERIOD_IN_FUTURE);
    }
    const rows = await this.loadPeriodicRows(scope, ctx, now, undefined);
    const missing = rows.filter((row) => !row.report);
    if (missing.length > GENERATE_MISSING_MAX_SECTIONS) {
      throw new AppBadRequestException(ErrorCode.REPORTS_GENERATE_TOO_MANY);
    }

    let created = 0;
    let failed = 0;
    for (let i = 0; i < missing.length; i += GENERATE_MISSING_BATCH) {
      const batch = missing.slice(i, i + GENERATE_MISSING_BATCH);
      const results = await Promise.allSettled(
        batch.map((row) =>
          ctx.kind === 'quarterly'
            ? this.quarterlyReports.generateOnDemand(
                row.section.club_section_id,
                ctx.year.year_id,
                ctx.quarter!,
              )
            : this.annualReports.generateOnDemand(
                row.section.club_section_id,
                ctx.year.year_id,
              ),
        ),
      );
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') {
          created += 1;
          return;
        }
        failed += 1;
        const reason =
          result.reason instanceof Error
            ? result.reason.message
            : String(result.reason);
        this.logger.error(
          `Failed to generate ${ctx.kind} report for section ${batch[index].section.club_section_id}: ${reason}`,
        );
      });
    }

    return { created, skipped: rows.length - missing.length, failed };
  }

  // ============================================================
  // Scope
  // ============================================================

  private async resolveScope(
    userId: string,
    kind: DeliveryKind,
    rawScope?: string,
  ): Promise<ResolvedTerritoryScope> {
    const resolved =
      await this.authorizationContext.resolveUserAuthorization(userId);
    if (kind !== 'monthly' && isCoordinatorOnlyForPeriodicReports(resolved)) {
      throw new AppForbiddenException(ErrorCode.PERIODIC_REPORTS_FORBIDDEN);
    }
    const base: ReportVisibilityScope =
      await resolveReportVisibilityScopeForActor(resolved, {}, () =>
        this.coordinationService.getEffectiveCoordinatorSectionIds(userId),
      );
    return resolveReportTerritoryScope(
      this.prisma,
      base,
      parseScopeParam(rawScope),
    );
  }

  private async assertSectionInScope(
    scope: ResolvedTerritoryScope,
    sectionId: number,
  ): Promise<void> {
    const section = await this.prisma.club_sections.findFirst({
      where: { club_section_id: sectionId, main_club_id: { not: null } },
      select: { club_section_id: true },
    });
    if (!section) {
      throw new AppNotFoundException(ErrorCode.CLUB_SECTION_NOT_FOUND);
    }
    const visible = await this.prisma.club_sections.count({
      where: { AND: [scope.sectionWhere, { club_section_id: sectionId }] },
    });
    if (visible === 0) {
      throw new AppForbiddenException(ErrorCode.REPORTS_SCOPE_FORBIDDEN);
    }
  }

  // ============================================================
  // Periods
  // ============================================================

  private async resolveMonthlyContext(
    query: DeliveryQuery,
  ): Promise<MonthlyContext> {
    const { year, month } = query;
    if (month === undefined || month < 1 || month > 12) {
      throw new AppBadRequestException(ErrorCode.MONTHLY_REPORT_INVALID_MONTH);
    }
    if (year === undefined) {
      throw new AppBadRequestException(ErrorCode.MONTHLY_REPORT_INVALID_YEAR);
    }
    const firstDay = new Date(Date.UTC(year, month - 1, 1));
    const ecclesiasticalYear = await this.prisma.ecclesiastical_years.findFirst(
      {
        where: { start_date: { lte: firstDay }, end_date: { gte: firstDay } },
        orderBy: { start_date: 'desc' },
        select: YEAR_SELECT,
      },
    );
    if (!ecclesiasticalYear) {
      throw new AppNotFoundException(ErrorCode.ANNUAL_REPORT_YEAR_NOT_FOUND);
    }
    const cutDay = await loadMonthlyCutDay(this.prisma);
    const endsInMonth =
      ecclesiasticalYear.end_date.getUTCFullYear() === year &&
      ecclesiasticalYear.end_date.getUTCMonth() + 1 === month;
    return {
      kind: 'monthly',
      year: ecclesiasticalYear,
      calendarYear: year,
      month,
      cutAt: monthlyCutAt(
        year,
        month,
        cutDay,
        endsInMonth ? ecclesiasticalYear : null,
      ),
      atYearClose: endsInMonth,
    };
  }

  private async resolvePeriodicContext(
    query: {
      kind: DeliveryKind;
      ecclesiastical_year_id?: number;
      quarter?: number;
    },
    now: Date,
  ): Promise<PeriodicContext> {
    const kind = query.kind === 'annual' ? 'annual' : 'quarterly';
    const year = await this.resolvePeriodicYear(
      query.ecclesiastical_year_id,
      now,
    );
    let quarter: number | null = null;
    let period: ReportPeriod;
    if (kind === 'quarterly') {
      quarter =
        query.quarter ?? ecclesiasticalQuarterOf(reportsToday(now), year) ?? 4;
      if (quarter < 1 || quarter > 4) {
        throw new AppBadRequestException(
          ErrorCode.QUARTERLY_REPORT_INVALID_QUARTER,
        );
      }
      period = ecclesiasticalQuarterPeriod(year, quarter);
    } else {
      period = ecclesiasticalYearPeriod(year);
    }

    const atYearClose = period.endDate.getTime() === year.end_date.getTime();
    const [cutDay, graceDays] = await Promise.all([
      loadMonthlyCutDay(this.prisma),
      this.periodicData.getFreezeGraceDays(),
    ]);
    const closesAt = atYearClose
      ? monthlyCutAt(0, 0, 0, year)
      : new Date(
          period.endExclusiveInstant.getTime() +
            graceDays * 24 * 60 * 60 * 1000,
        );
    return { kind, year, quarter, period, atYearClose, cutDay, closesAt };
  }

  /** The requested year; without one, the year covering today, else the last that ended. */
  private async resolvePeriodicYear(
    yearId: number | undefined,
    now: Date,
  ): Promise<YearRow> {
    if (yearId !== undefined) {
      const year = await this.prisma.ecclesiastical_years.findUnique({
        where: { year_id: yearId },
        select: YEAR_SELECT,
      });
      if (!year) {
        throw new AppNotFoundException(ErrorCode.ANNUAL_REPORT_YEAR_NOT_FOUND);
      }
      return year;
    }
    const today = reportsToday(now);
    const year =
      (await this.prisma.ecclesiastical_years.findFirst({
        where: { start_date: { lte: today }, end_date: { gte: today } },
        orderBy: { start_date: 'desc' },
        select: YEAR_SELECT,
      })) ??
      (await this.prisma.ecclesiastical_years.findFirst({
        where: { end_date: { lt: today } },
        orderBy: { end_date: 'desc' },
        select: YEAR_SELECT,
      }));
    if (!year) {
      throw new AppNotFoundException(ErrorCode.ANNUAL_REPORT_YEAR_NOT_FOUND);
    }
    return year;
  }

  // ============================================================
  // Loading
  // ============================================================

  private sectionFilter(
    scope: ResolvedTerritoryScope,
    clubTypeId?: number,
  ): Prisma.club_sectionsWhereInput {
    return {
      AND: [
        scope.sectionWhere,
        {
          main_club_id: { not: null },
          clubs: { active: true },
          ...(clubTypeId !== undefined && { club_type_id: clubTypeId }),
        },
      ],
    };
  }

  /** Active sections of the scope, every club type: the territory list. */
  private loadTerritorySections(
    scope: ResolvedTerritoryScope,
  ): Promise<TerritorySectionRow[]> {
    return this.prisma.club_sections.findMany({
      where: { AND: [this.sectionFilter(scope), { active: true }] },
      select: TERRITORY_SECTION_SELECT,
    });
  }

  /**
   * One row per section that owes the month: an enrollment of the month's
   * ecclesiastical year that is active (or closed with the year), plus any
   * section that has a report for the month whatever its enrollment status.
   * The latter is listed but adds to no total (`countsInMonthlyTotals`).
   */
  private async loadMonthlyRows(
    scope: ResolvedTerritoryScope,
    ctx: MonthlyContext,
    now: Date,
    clubTypeId?: number,
  ): Promise<MonthlyRowState[]> {
    const enrollments = await this.prisma.club_enrollments.findMany({
      where: {
        ecclesiastical_year_id: ctx.year.year_id,
        club_section: this.sectionFilter(scope, clubTypeId),
        OR: [
          { status: { in: OWING_ENROLLMENT_STATUSES } },
          {
            monthly_reports: {
              some: { year: ctx.calendarYear, month: ctx.month },
            },
          },
        ],
      },
      select: {
        club_enrollment_id: true,
        status: true,
        club_section: { select: TERRITORY_SECTION_SELECT },
        monthly_reports: {
          where: { year: ctx.calendarYear, month: ctx.month },
          select: {
            monthly_report_id: true,
            status: true,
            submitted_at: true,
            delivered_via: true,
            manual_data: { select: { manual_data_id: true } },
          },
        },
      },
    });

    const yearClosed = isYearClosed(ctx.year, now);
    const bySection = new Map<number, MonthlyRowState>();
    for (const enrollment of enrollments) {
      const raw = enrollment.monthly_reports[0];
      const report = raw
        ? {
            monthly_report_id: raw.monthly_report_id,
            status: raw.status,
            has_club_data: raw.manual_data !== null,
            submitted_at: raw.submitted_at,
            delivered_via: raw.delivered_via,
          }
        : null;
      const state = resolveMonthlyState({
        report,
        enrollmentStatus: enrollment.status,
        yearClosed,
        cutAt: ctx.cutAt,
        now,
      });
      const row: MonthlyRowState = {
        section: enrollment.club_section,
        enrollment_status: enrollment.status,
        report,
        ...state,
      };
      const sectionId = enrollment.club_section.club_section_id;
      const existing = bySection.get(sectionId);
      // Several enrollments of one section in a year: the one with a report wins.
      if (!existing || (!existing.report && report)) {
        bySection.set(sectionId, row);
      }
    }
    return [...bySection.values()];
  }

  private async loadPeriodicRows(
    scope: ResolvedTerritoryScope,
    ctx: PeriodicContext,
    now: Date,
    clubTypeId: number | undefined,
    options: { includeNotOwed?: boolean } = {},
  ): Promise<PeriodicRowState[]> {
    const sections = await this.prisma.club_sections.findMany({
      where: this.sectionFilter(scope, clubTypeId),
      select: { ...TERRITORY_SECTION_SELECT, active: true },
    });
    if (sections.length === 0) return [];
    const ids = sections.map((s) => s.club_section_id);
    const months = ctx.period.months;

    const [monthlyReports, reports, enrollments] = await Promise.all([
      this.prisma.monthly_reports.findMany({
        where: {
          club_enrollment: { club_section_id: { in: ids } },
          OR: months.map(({ year, month }) => ({ year, month })),
        },
        select: {
          monthly_report_id: true,
          year: true,
          month: true,
          status: true,
          submitted_at: true,
          manual_data: { select: { manual_data_id: true } },
          club_enrollment: { select: { club_section_id: true, status: true } },
        },
      }),
      this.loadPeriodicReports(ctx, ids),
      this.prisma.club_enrollments.findMany({
        where: {
          club_section_id: { in: ids },
          ecclesiastical_year_id: ctx.year.year_id,
        },
        select: { club_section_id: true, status: true },
      }),
    ]);

    // A section with several enrollments in the year: the one that owes wins.
    const enrollmentBySection = new Map<number, string>();
    for (const enrollment of enrollments) {
      const current = enrollmentBySection.get(enrollment.club_section_id);
      if (current === undefined || !enrollmentOwesMonths(current)) {
        enrollmentBySection.set(enrollment.club_section_id, enrollment.status);
      }
    }

    const monthlyBySection = new Map<
      number,
      Map<string, (typeof monthlyReports)[number]>
    >();
    for (const report of monthlyReports) {
      const sectionId = report.club_enrollment.club_section_id;
      const byMonth = monthlyBySection.get(sectionId) ?? new Map();
      const key = monthKey(report.year, report.month);
      const existing = byMonth.get(key);
      if (!existing || report.status === 'submitted') byMonth.set(key, report);
      monthlyBySection.set(sectionId, byMonth);
    }

    const yearClosed = isYearClosed(ctx.year, now);
    const closingMonth = {
      year: ctx.year.end_date.getUTCFullYear(),
      month: ctx.year.end_date.getUTCMonth() + 1,
    };
    const rows: PeriodicRowState[] = [];
    const todayMs = reportsToday(now).getTime();
    for (const section of sections) {
      const byMonth =
        monthlyBySection.get(section.club_section_id) ?? new Map();
      const reported = new Set<string>(byMonth.keys());
      const enrollmentStatus =
        enrollmentBySection.get(section.club_section_id) ?? null;
      const enrolled = enrollmentOwesMonths(enrollmentStatus);
      // Same universe as the monthly delivery (`owedMonthsOf`): the enrollment
      // of the period's year owes every month, a report owes its own.
      const applicable = owedMonthsOf(months, {
        createdAt: section.created_at,
        reported,
        operatesMonth: () => enrolled,
      });
      if (applicable.length === 0 && !options.includeNotOwed) continue;

      const monthStates: PeriodicRowState['months'] = [];
      for (const ym of applicable) {
        const isClosing =
          ym.year === closingMonth.year && ym.month === closingMonth.month;
        const cutAt = monthlyCutAt(
          ym.year,
          ym.month,
          ctx.cutDay,
          isClosing ? ctx.year : null,
        );
        const raw = byMonth.get(monthKey(ym.year, ym.month));
        const started = Date.UTC(ym.year, ym.month - 1, 1) <= todayMs;
        const report = {
          monthly_report_id: raw?.monthly_report_id ?? null,
          status: raw?.status ?? null,
          has_club_data: raw ? raw.manual_data !== null : false,
        };
        if (!started && !raw) {
          monthStates.push({
            year: ym.year,
            month: ym.month,
            state: 'not_started',
            capture_kind: null,
            late_reason: null,
            delivered_at: null,
            days_late: 0,
            cut_at: cutAt,
            ...report,
          });
          continue;
        }
        const state = resolveMonthlyState({
          report: raw
            ? { status: raw.status, has_club_data: report.has_club_data }
            : null,
          enrollmentStatus: raw?.club_enrollment.status ?? enrollmentStatus,
          yearClosed,
          cutAt,
          now,
        });
        monthStates.push({
          year: ym.year,
          month: ym.month,
          state: state.state,
          capture_kind: state.capture_kind,
          late_reason: state.late_reason,
          delivered_at: raw?.status === 'submitted' ? raw.submitted_at : null,
          days_late: state.days_late,
          cut_at: cutAt,
          ...report,
        });
      }

      const today = todayMs;
      rows.push({
        section,
        report: reports.get(section.club_section_id) ?? null,
        months_total: applicable.length,
        months_elapsed: applicable.filter(
          (ym) => Date.UTC(ym.year, ym.month, 1) <= today,
        ).length,
        months_submitted: monthStates.filter(
          (m) => m.state === 'delivered' || m.state === 'empty',
        ).length,
        months_late: monthStates
          .filter((m) => m.state === 'late')
          .map(({ year, month }) => ({ year, month })),
        months_in_capture: monthStates
          .filter((m) => m.state === 'capture')
          .map(({ year, month }) => ({ year, month })),
        months: monthStates,
      });
    }
    return rows;
  }

  private async loadPeriodicReports(
    ctx: PeriodicContext,
    sectionIds: number[],
  ): Promise<Map<number, NonNullable<PeriodicRowState['report']>>> {
    const select = {
      club_section_id: true,
      status: true,
      auto_generated_at: true,
      finalized_at: true,
      recalculated_at: true,
    } as const;
    const map = new Map<number, NonNullable<PeriodicRowState['report']>>();
    if (ctx.kind === 'quarterly') {
      const rows = await this.prisma.quarterly_reports.findMany({
        where: {
          club_section_id: { in: sectionIds },
          ecclesiastical_year_id: ctx.year.year_id,
          quarter: ctx.quarter!,
        },
        select: { ...select, quarterly_report_id: true },
      });
      for (const row of rows) {
        map.set(row.club_section_id, {
          report_id: row.quarterly_report_id,
          status: row.status,
          auto_generated_at: row.auto_generated_at,
          finalized_at: row.finalized_at,
          recalculated_at: row.recalculated_at,
        });
      }
      return map;
    }
    const rows = await this.prisma.annual_reports.findMany({
      where: {
        club_section_id: { in: sectionIds },
        ecclesiastical_year_id: ctx.year.year_id,
      },
      select: { ...select, annual_report_id: true },
    });
    for (const row of rows) {
      map.set(row.club_section_id, {
        report_id: row.annual_report_id,
        status: row.status,
        auto_generated_at: row.auto_generated_at,
        finalized_at: row.finalized_at,
        recalculated_at: row.recalculated_at,
      });
    }
    return map;
  }

  private async loadSnapshotFigures(
    reportIds: string[],
  ): Promise<Map<string, MonthlySnapshotFigures>> {
    const map = new Map<string, MonthlySnapshotFigures>();
    if (reportIds.length === 0) return map;
    const rows = await this.prisma.monthly_reports.findMany({
      where: { monthly_report_id: { in: reportIds } },
      select: { monthly_report_id: true, snapshot_data: true },
    });
    for (const row of rows) {
      const snapshot = row.snapshot_data as {
        member_count?: number;
        activities?: { total?: number };
      } | null;
      map.set(row.monthly_report_id, {
        member_count: snapshot?.member_count ?? null,
        activities_count: snapshot?.activities?.total ?? null,
      });
    }
    return map;
  }

  private async loadClosingBalances(
    kind: 'quarterly' | 'annual',
    reportIds: number[],
  ): Promise<Map<number, number | null>> {
    const map = new Map<number, number | null>();
    if (reportIds.length === 0) return map;
    const read = (data: unknown): number | null => {
      const value = (data as { finances?: { total_balance?: unknown } } | null)
        ?.finances?.total_balance;
      return typeof value === 'number' ? value : null;
    };
    if (kind === 'quarterly') {
      const rows = await this.prisma.quarterly_reports.findMany({
        where: { quarterly_report_id: { in: reportIds } },
        select: { quarterly_report_id: true, computed_data: true },
      });
      rows.forEach((row) =>
        map.set(row.quarterly_report_id, read(row.computed_data)),
      );
    } else {
      const rows = await this.prisma.annual_reports.findMany({
        where: { annual_report_id: { in: reportIds } },
        select: { annual_report_id: true, computed_data: true },
      });
      rows.forEach((row) =>
        map.set(row.annual_report_id, read(row.computed_data)),
      );
    }
    return map;
  }

  private async loadComputedData(
    kind: 'quarterly' | 'annual',
    reportId: number,
  ): Promise<unknown> {
    const row =
      kind === 'quarterly'
        ? await this.prisma.quarterly_reports.findUnique({
            where: { quarterly_report_id: reportId },
            select: { computed_data: true },
          })
        : await this.prisma.annual_reports.findUnique({
            where: { annual_report_id: reportId },
            select: { computed_data: true },
          });
    return row?.computed_data ?? null;
  }

  /** Top achievers ordered by count and name, never with place numbers. */
  private withoutPlaces(data: unknown): unknown {
    if (!data || typeof data !== 'object') return data ?? null;
    const record = data as { top_achievers?: unknown };
    if (!Array.isArray(record.top_achievers)) return data;
    type Achiever = { name?: string; honors_count?: number; rank?: unknown };
    const achievers = (record.top_achievers as Achiever[])
      .map(({ rank: _rank, ...rest }) => {
        const copy: Achiever & { position?: unknown } = rest;
        delete copy.position;
        return copy;
      })
      .sort(
        (a, b) =>
          (b.honors_count ?? 0) - (a.honors_count ?? 0) ||
          (a.name ?? '').localeCompare(b.name ?? '', 'es'),
      );
    return { ...record, top_achievers: achievers };
  }

  // ============================================================
  // Shapes
  // ============================================================

  private yearRef(year: YearRow) {
    return {
      year_id: year.year_id,
      label: ecclesiasticalYearName(year),
      start_date: ymd(year.start_date),
      end_date: ymd(year.end_date),
      active: year.active,
    };
  }

  private monthlyPeriodRef(ctx: MonthlyContext, now: Date) {
    const start = new Date(Date.UTC(ctx.calendarYear, ctx.month - 1, 1));
    const end = new Date(Date.UTC(ctx.calendarYear, ctx.month, 0));
    const elapsed = reportsToday(now).getTime() > end.getTime();
    return {
      kind: 'monthly' as const,
      year: ctx.calendarYear,
      month: ctx.month,
      quarter: null,
      label: `${new Intl.DateTimeFormat('es', { month: 'long', timeZone: 'UTC' }).format(start)} ${ctx.calendarYear}`,
      range: { start: ymd(start), end: ymd(end) },
      months: [{ year: ctx.calendarYear, month: ctx.month }],
      cut_at: ctx.cutAt.toISOString(),
      at_year_close: ctx.atYearClose,
      state:
        now.getTime() < ctx.cutAt.getTime()
          ? ('capture' as const)
          : ('delivered' as const),
      months_elapsed: elapsed ? 1 : 0,
      months_total: 1,
      closes_at: ctx.cutAt.toISOString(),
      finalized_at: null,
    };
  }

  private periodicPeriodRef(
    ctx: PeriodicContext,
    rows: PeriodicRowState[],
    now: Date,
  ) {
    const today = reportsToday(now).getTime();
    const finalized = rows
      .map((row) => row.report?.finalized_at)
      .filter((date): date is Date => !!date)
      .sort((a, b) => b.getTime() - a.getTime());
    return {
      kind: ctx.kind,
      year: ctx.period.months[0].year,
      month: null,
      quarter: ctx.quarter,
      label:
        ctx.kind === 'quarterly'
          ? quarterLabel(ctx.year, ctx.quarter!, 'es')
          : ecclesiasticalYearName(ctx.year),
      range: {
        start: ymd(ctx.period.startDate),
        end: ymd(ctx.period.endDate),
      },
      months: ctx.period.months,
      cut_at: null,
      at_year_close: ctx.atYearClose,
      state:
        now.getTime() < ctx.closesAt.getTime()
          ? ('running' as const)
          : ('closed' as const),
      months_elapsed: ctx.period.months.filter(
        (ym) => Date.UTC(ym.year, ym.month, 1) <= today,
      ).length,
      months_total: ctx.period.months.length,
      closes_at: ctx.closesAt.toISOString(),
      finalized_at: finalized[0]?.toISOString() ?? null,
    };
  }

  private scopeRef(
    scope: ResolvedTerritoryScope,
    rows: { section: TerritorySectionRow }[],
  ) {
    return {
      level: scope.level,
      id: scope.id,
      name: scope.name,
      path: scope.path,
      club_count: new Set(rows.map((row) => row.section.clubs?.club_id)).size,
      section_count: rows.length,
    };
  }

  /**
   * Children are the next territory level of every active section in scope,
   * so a territory without sections owing the period still shows up with
   * `operates: false` and zero counts. Club and section counts come from the
   * rows that owe the period, the same universe as the scope header; club
   * types describe the whole territory.
   */
  private groupChildren<R extends { section: TerritorySectionRow }, C>(
    rows: R[],
    territory: TerritorySectionRow[],
    level: TerritoryChildLevel,
    count: (rows: R[]) => C,
  ) {
    const groups = new Map<
      number,
      {
        id: number;
        name: string;
        rows: R[];
        clubs: Set<number>;
        types: Map<number, string>;
      }
    >();
    const ensure = (section: TerritorySectionRow) => {
      const ref = territoryChildRef(section, level);
      if (!ref) return null;
      const group = groups.get(ref.id) ?? {
        ...ref,
        rows: [],
        clubs: new Set<number>(),
        types: new Map<number, string>(),
      };
      if (section.club_types) {
        group.types.set(
          section.club_types.club_type_id,
          section.club_types.name,
        );
      }
      groups.set(ref.id, group);
      return group;
    };
    territory.forEach((section) => ensure(section));
    for (const row of rows) {
      const group = ensure(row.section);
      if (!group) continue;
      group.rows.push(row);
      if (row.section.clubs) group.clubs.add(row.section.clubs.club_id);
    }
    return [...groups.values()]
      .sort((a, b) => a.name.localeCompare(b.name, 'es') || a.id - b.id)
      .map((group) => ({
        level,
        id: group.id,
        name: group.name,
        club_count: group.clubs.size,
        section_count: group.rows.length,
        club_types: [...group.types.entries()]
          .map(([club_type_id, name]) => ({
            club_type_id,
            slug: clubTypeSlug(name),
            name,
          }))
          .sort((a, b) => a.club_type_id - b.club_type_id),
        operates: group.rows.length > 0,
        counts: count(group.rows),
      }));
  }

  private monthlyRow(
    row: MonthlyRowState,
    ctx: MonthlyContext,
    figures: Map<string, MonthlySnapshotFigures>,
  ) {
    return buildMonthlyDeliveryRow(
      row,
      ctx.cutAt,
      ctx.atYearClose,
      row.report ? figures.get(row.report.monthly_report_id) : undefined,
    );
  }

  private periodicRow(
    row: PeriodicRowState,
    ctx: PeriodicContext,
    balances: Map<number, number | null>,
  ) {
    const refs = territorySectionRefs(row.section);
    return {
      ...refs,
      report_id: row.report?.report_id ?? null,
      status: row.report
        ? row.report.status === 'finalized'
          ? ('closed' as const)
          : ('running' as const)
        : null,
      months_total: row.months_total,
      months_elapsed: row.months_elapsed,
      months_submitted: row.months_submitted,
      months_late: row.months_late,
      months_in_capture: row.months_in_capture,
      closing_balance: row.report
        ? (balances.get(row.report.report_id) ?? null)
        : null,
      calculated_at: row.report?.auto_generated_at?.toISOString() ?? null,
      finalized_at: row.report?.finalized_at?.toISOString() ?? null,
      recalculated_at: row.report?.recalculated_at?.toISOString() ?? null,
      at_year_close: ctx.atYearClose,
    };
  }
}
