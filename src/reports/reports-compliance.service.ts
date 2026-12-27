import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  AppBadRequestException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import { CoordinationService } from '../coordination/coordination.service';
import {
  buildReportClubSectionWhere,
  resolveReportVisibilityScopeForActor,
} from './report-visibility-scope';
import {
  loadOwedMonths,
  OWING_ENROLLMENT_STATUSES,
  owesPeriod,
} from './operating-sections';
import { MONTHLY_REPORT_CLOSED_UNDELIVERED } from '../year-end/year-end-closure.types';
import {
  ecclesiasticalQuarters,
  ecclesiasticalYearPeriod,
  reportsToday,
  type YearMonth,
} from './periodic-report-period';
import { loadMonthlyCutDay, monthlyCutAt } from './monthly-delivery-state';

/** Monthly: only `submitted` counts. Quarterly / annual: closed by an admin. */
const MONTHLY_SUBMITTED_STATUSES = new Set(['submitted']);
const CLUB_REPORT_SUBMITTED_STATUSES = new Set(['finalized', 'archived']);

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

export type ComplianceCounts = {
  expected: number;
  submitted: number;
  /** Of `submitted`: monthly reports delivered without club data (always 0 for quarterly / annual). */
  submitted_empty: number;
  pending: number;
  overdue: number;
};

export type ComplianceFilters = {
  ecclesiasticalYearId?: number;
  clubTypeId?: number;
  divisionId?: number;
  unionId?: number;
  localFieldId?: number;
  /** Calendar year that narrows `month` / `quarter` (optional). */
  year?: number;
  month?: number;
  quarter?: number;
  page?: number;
  limit?: number;
};

type Period = {
  year: number;
  /** Month (1-12) or quarter (1-4), depending on the report type. */
  index: number;
  /** First instant after the period. */
  endsAt: Date;
  /**
   * Due date: `due_day` of the month after the period, 23:00 UTC. The month
   * (and quarter) that contains the year's end_date is due at E + 1, when the
   * year closes.
   */
  dueAt: Date;
};

type PeriodOutcome = 'submitted' | 'pending' | 'overdue' | 'not_due';

const emptyCounts = (): ComplianceCounts => ({
  expected: 0,
  submitted: 0,
  submitted_empty: 0,
  pending: 0,
  overdue: 0,
});

function addOutcome(
  counts: ComplianceCounts,
  outcome: PeriodOutcome,
  submittedEmpty = false,
): void {
  if (outcome === 'not_due') return;
  counts.expected += 1;
  counts[outcome] += 1;
  if (outcome === 'submitted' && submittedEmpty) counts.submitted_empty += 1;
}

/**
 * A period counts once it has ended (or once its report was submitted early):
 * submitted -> submitted; otherwise pending until the due date, overdue after.
 * An open period without a submitted report is not expected yet.
 */
export function classifyPeriod(
  period: Pick<Period, 'endsAt' | 'dueAt'>,
  submitted: boolean,
  now: Date,
): PeriodOutcome {
  if (submitted) return 'submitted';
  if (now.getTime() < period.endsAt.getTime()) return 'not_due';
  return now.getTime() < period.dueAt.getTime() ? 'pending' : 'overdue';
}

/**
 * Calendar months inside [start, end] (UTC dates). With `closingYear`, the
 * month that contains its end_date is due when the year closes (E + 1).
 */
export function monthlyPeriods(
  start: Date,
  end: Date,
  dueDay: number,
  closingYear?: { end_date: Date },
): Period[] {
  const periods: Period[] = [];
  for (
    let cursor = new Date(
      Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1),
    );
    cursor.getTime() <= end.getTime();
    cursor = new Date(
      Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1),
    )
  ) {
    const year = cursor.getUTCFullYear();
    const month = cursor.getUTCMonth();
    const isClosing =
      closingYear !== undefined &&
      closingYear.end_date.getUTCFullYear() === year &&
      closingYear.end_date.getUTCMonth() === month;
    periods.push({
      year,
      index: month + 1,
      endsAt: new Date(Date.UTC(year, month + 1, 1)),
      dueAt: monthlyCutAt(
        year,
        month + 1,
        dueDay,
        isClosing ? closingYear : null,
      ),
    });
  }
  return periods;
}

export type QuarterPeriod = Period & {
  /** Calendar months of the quarter, oldest first. */
  months: YearMonth[];
};

/**
 * The four quarters of the ecclesiastical year, counted from its start_date.
 * `year` is the calendar year of the quarter's first month; `index` the
 * quarter (1-4). Each is due when its last month is due.
 */
export function quarterlyPeriods(
  ecclesiasticalYear: { start_date: Date; end_date: Date },
  dueDay: number,
): QuarterPeriod[] {
  const months = monthlyPeriods(
    ecclesiasticalYear.start_date,
    ecclesiasticalYear.end_date,
    dueDay,
    ecclesiasticalYear,
  );
  return ecclesiasticalQuarters(ecclesiasticalYear).map(
    ({ quarter, period }) => {
      const last = period.months[period.months.length - 1];
      const lastMonth = months.find(
        (m) => m.year === last.year && m.index === last.month,
      );
      return {
        year: period.months[0].year,
        index: quarter,
        endsAt: new Date(Date.UTC(last.year, last.month, 1)),
        dueAt:
          lastMonth?.dueAt ??
          monthlyCutAt(last.year, last.month, dueDay, ecclesiasticalYear),
        months: period.months,
      };
    },
  );
}

/**
 * Read-only compliance of monthly, quarterly and annual reports per club for
 * one ecclesiastical year. Visibility is the SAME as the admin report lists
 * (resolveReportVisibilityScopeForActor): territory for territorial roles,
 * coordinator_assignments for coordinators, the active club section
 * otherwise. Monthly counts use only the enrolled sections in that scope,
 * like the delivery board and the panel home. Quarterly
 * and annual reports belong to a SECTION: each section in scope that should
 * have one for a period (it has an applicable month in it, and it is active,
 * which the scope already requires) adds one expected report to its club's
 * counts, matched on `${club_section_id}:${quarter}` within the year
 * (quarters count from its start_date; annual: `club_section_id`).
 */
@Injectable()
export class ReportsComplianceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorizationContext: AuthorizationContextService,
    private readonly coordinationService: CoordinationService,
  ) {}

  async getCompliance(
    userId: string,
    filters: ComplianceFilters,
    now: Date = new Date(),
  ) {
    this.validateFilters(filters);

    const resolved =
      await this.authorizationContext.resolveUserAuthorization(userId);
    const scope = await resolveReportVisibilityScopeForActor(
      resolved,
      {
        divisionId: filters.divisionId,
        unionId: filters.unionId,
        localFieldId: filters.localFieldId,
      },
      () => this.coordinationService.getEffectiveCoordinatorSectionIds(userId),
    );

    const ecclesiasticalYear = await this.resolveEcclesiasticalYear(
      filters.ecclesiasticalYearId,
      now,
    );
    const dueDay = await loadMonthlyCutDay(this.prisma);

    const sectionWhere = buildReportClubSectionWhere(scope, {
      active: true,
      ...(filters.clubTypeId !== undefined && {
        club_type_id: filters.clubTypeId,
      }),
      AND: [{ clubs: { is: { active: true } } }],
    } satisfies Prisma.club_sectionsWhereInput);

    const sections = await this.prisma.club_sections.findMany({
      where: sectionWhere,
      select: {
        club_section_id: true,
        club_type_id: true,
        created_at: true,
        club_types: { select: { name: true } },
        clubs: {
          select: {
            club_id: true,
            name: true,
            local_field_id: true,
            local_fields: { select: { name: true } },
          },
        },
      },
    });

    const clubs = new Map<
      number,
      {
        club_id: number;
        club_name: string;
        local_field_id: number | null;
        local_field_name: string | null;
        sections: Array<{
          club_section_id: number;
          club_type_id: number;
          club_type_name: string | null;
        }>;
        monthly: ComplianceCounts;
        quarterly: ComplianceCounts;
        annual: ComplianceCounts;
      }
    >();
    const clubIdBySection = new Map<number, number>();
    const createdAtBySection = new Map<number, Date | null>();

    for (const section of sections) {
      const club = section.clubs;
      if (!club) continue;
      clubIdBySection.set(section.club_section_id, club.club_id);
      createdAtBySection.set(
        section.club_section_id,
        section.created_at ?? null,
      );
      const entry = clubs.get(club.club_id) ?? {
        club_id: club.club_id,
        club_name: club.name,
        local_field_id: club.local_field_id ?? null,
        local_field_name: club.local_fields?.name ?? null,
        sections: [],
        monthly: emptyCounts(),
        quarterly: emptyCounts(),
        annual: emptyCounts(),
      };
      entry.sections.push({
        club_section_id: section.club_section_id,
        club_type_id: section.club_type_id,
        club_type_name: section.club_types?.name ?? null,
      });
      clubs.set(club.club_id, entry);
    }

    const sectionIds = [...clubIdBySection.keys()];
    const { start_date: start, end_date: end } = ecclesiasticalYear;

    // Months each section owes over the whole year (the monthly delivery
    // universe): a quarter or the year is owed when one of its months is.
    const yearPeriod = ecclesiasticalYearPeriod(ecclesiasticalYear);
    const owedBySection = await loadOwedMonths(
      this.prisma,
      sectionIds.map((sectionId) => ({
        club_section_id: sectionId,
        created_at: createdAtBySection.get(sectionId) ?? null,
      })),
      yearPeriod.months,
    );
    const owes = (sectionId: number, periodMonths: YearMonth[]): boolean =>
      owesPeriod(owedBySection.get(sectionId), periodMonths);

    // ── Monthly (per in-scope section enrollment) ──
    const months = monthlyPeriods(
      start,
      end,
      dueDay,
      ecclesiasticalYear,
    ).filter(
      (period) =>
        (filters.month === undefined || period.index === filters.month) &&
        (filters.year === undefined || period.year === filters.year),
    );
    const monthlyTotals = emptyCounts();
    const monthlyByPeriod = new Map<string, ComplianceCounts>(
      months.map((period) => [`${period.year}-${period.index}`, emptyCounts()]),
    );

    if (sectionIds.length > 0 && months.length > 0) {
      const enrollments = await this.prisma.club_enrollments.findMany({
        where: {
          ecclesiastical_year_id: ecclesiasticalYear.year_id,
          club_section_id: { in: sectionIds },
          // Only enrolled sections add to the monthly totals.
          status: { in: OWING_ENROLLMENT_STATUSES },
        },
        select: {
          club_enrollment_id: true,
          club_section_id: true,
          monthly_reports: {
            where: {
              OR: months.map((period) => ({
                year: period.year,
                month: period.index,
              })),
            },
            select: {
              year: true,
              month: true,
              status: true,
              manual_data: { select: { manual_data_id: true } },
            },
          },
        },
      });

      const counted = new Set<string>();
      for (const enrollment of enrollments) {
        const clubId = clubIdBySection.get(enrollment.club_section_id);
        const club = clubId !== undefined ? clubs.get(clubId) : undefined;
        if (!club) continue;
        const submittedReports = enrollment.monthly_reports.filter((report) =>
          MONTHLY_SUBMITTED_STATUSES.has(report.status),
        );
        const submitted = new Set(
          submittedReports.map((report) => `${report.year}-${report.month}`),
        );
        const submittedEmpty = new Set(
          submittedReports
            .filter((report) => report.manual_data === null)
            .map((report) => `${report.year}-${report.month}`),
        );
        const closedUndelivered = new Set(
          enrollment.monthly_reports
            .filter(
              (report) => report.status === MONTHLY_REPORT_CLOSED_UNDELIVERED,
            )
            .map((report) => `${report.year}-${report.month}`),
        );
        for (const period of months) {
          const key = `${period.year}-${period.index}`;
          // Same universe as the delivery board: only owed months, once per
          // section; «cerrado sin entregar» is neither expected nor late.
          const sectionKey = `${enrollment.club_section_id}:${key}`;
          if (
            counted.has(sectionKey) ||
            closedUndelivered.has(key) ||
            !owes(enrollment.club_section_id, [
              { year: period.year, month: period.index },
            ])
          ) {
            continue;
          }
          counted.add(sectionKey);
          const outcome = classifyPeriod(period, submitted.has(key), now);
          const empty = submittedEmpty.has(key);
          addOutcome(club.monthly, outcome, empty);
          addOutcome(monthlyTotals, outcome, empty);
          addOutcome(monthlyByPeriod.get(key)!, outcome, empty);
        }
      }
    }

    // ── Quarterly (per section) ──
    const quarters = quarterlyPeriods(ecclesiasticalYear, dueDay).filter(
      (period) =>
        (filters.quarter === undefined || period.index === filters.quarter) &&
        (filters.year === undefined || period.year === filters.year),
    );
    const quarterlyTotals = emptyCounts();
    const quarterlyByPeriod = new Map<string, ComplianceCounts>(
      quarters.map((period) => [
        `${period.year}-${period.index}`,
        emptyCounts(),
      ]),
    );

    if (sectionIds.length > 0 && quarters.length > 0) {
      const rows = await this.prisma.quarterly_reports.findMany({
        where: {
          club_section_id: { in: sectionIds },
          ecclesiastical_year_id: ecclesiasticalYear.year_id,
          quarter: { in: quarters.map((period) => period.index) },
        },
        select: {
          club_section_id: true,
          quarter: true,
          status: true,
        },
      });
      const submitted = new Set(
        rows
          .filter((row) => CLUB_REPORT_SUBMITTED_STATUSES.has(row.status))
          .map((row) => `${row.club_section_id}:${row.quarter}`),
      );
      for (const sectionId of sectionIds) {
        const club = clubs.get(clubIdBySection.get(sectionId)!)!;
        for (const period of quarters) {
          const key = `${period.year}-${period.index}`;
          if (!owes(sectionId, period.months)) continue;
          const outcome = classifyPeriod(
            period,
            submitted.has(`${sectionId}:${period.index}`),
            now,
          );
          addOutcome(club.quarterly, outcome);
          addOutcome(quarterlyTotals, outcome);
          addOutcome(quarterlyByPeriod.get(key)!, outcome);
        }
      }
    }

    // ── Annual (per section, the whole ecclesiastical year) ──
    const annualTotals = emptyCounts();
    if (sectionIds.length > 0) {
      const annualPeriod = {
        // end_date is a DATE: the year closes when that day is over.
        endsAt: new Date(
          Date.UTC(
            end.getUTCFullYear(),
            end.getUTCMonth(),
            end.getUTCDate() + 1,
          ),
        ),
        dueAt: monthlyCutAt(0, 0, dueDay, ecclesiasticalYear),
      };
      const rows = await this.prisma.annual_reports.findMany({
        where: {
          club_section_id: { in: sectionIds },
          ecclesiastical_year_id: ecclesiasticalYear.year_id,
        },
        select: { club_section_id: true, status: true },
      });
      const submitted = new Set(
        rows
          .filter((row) => CLUB_REPORT_SUBMITTED_STATUSES.has(row.status))
          .map((row) => row.club_section_id),
      );
      for (const sectionId of sectionIds) {
        if (!owes(sectionId, yearPeriod.months)) continue;
        const club = clubs.get(clubIdBySection.get(sectionId)!)!;
        const outcome = classifyPeriod(
          annualPeriod,
          submitted.has(sectionId),
          now,
        );
        addOutcome(club.annual, outcome);
        addOutcome(annualTotals, outcome);
      }
    }

    const ordered = [...clubs.values()]
      .map((club) => ({
        ...club,
        sections: [...club.sections].sort(
          (a, b) => a.club_section_id - b.club_section_id,
        ),
      }))
      .sort(
        (a, b) =>
          a.club_name.localeCompare(b.club_name, 'es') || a.club_id - b.club_id,
      );
    const page = Math.max(filters.page ?? 1, 1);
    const limit = Math.min(
      Math.max(filters.limit ?? DEFAULT_LIMIT, 1),
      MAX_LIMIT,
    );
    const skip = (page - 1) * limit;

    return {
      as_of: now.toISOString(),
      due_day: dueDay,
      ecclesiastical_year: {
        year_id: ecclesiasticalYear.year_id,
        start_date: start,
        end_date: end,
      },
      totals: {
        clubs: ordered.length,
        monthly: {
          ...monthlyTotals,
          by_period: months.map((period) => ({
            year: period.year,
            month: period.index,
            due_at: period.dueAt.toISOString(),
            ...monthlyByPeriod.get(`${period.year}-${period.index}`)!,
          })),
        },
        quarterly: {
          ...quarterlyTotals,
          by_period: quarters.map((period) => ({
            year: period.year,
            quarter: period.index,
            due_at: period.dueAt.toISOString(),
            ...quarterlyByPeriod.get(`${period.year}-${period.index}`)!,
          })),
        },
        annual: annualTotals,
      },
      total: ordered.length,
      page,
      limit,
      items: ordered.slice(skip, skip + limit),
    };
  }

  private validateFilters(filters: ComplianceFilters): void {
    if (
      filters.month !== undefined &&
      (filters.month < 1 || filters.month > 12)
    ) {
      throw new AppBadRequestException(ErrorCode.MONTHLY_REPORT_INVALID_MONTH);
    }
    if (
      filters.quarter !== undefined &&
      (filters.quarter < 1 || filters.quarter > 4)
    ) {
      throw new AppBadRequestException(
        ErrorCode.QUARTERLY_REPORT_INVALID_QUARTER,
      );
    }
  }

  /**
   * The requested year; without one, the active year, else the last year that
   * ended (after the year closes and before the next one is active).
   */
  private async resolveEcclesiasticalYear(
    yearId: number | undefined,
    now: Date,
  ) {
    const select = { year_id: true, start_date: true, end_date: true };
    const year =
      yearId !== undefined
        ? await this.prisma.ecclesiastical_years.findUnique({
            where: { year_id: yearId },
            select,
          })
        : ((await this.prisma.ecclesiastical_years.findFirst({
            where: { active: true },
            orderBy: { start_date: 'desc' },
            select,
          })) ??
          (await this.prisma.ecclesiastical_years.findFirst({
            where: { end_date: { lt: reportsToday(now) } },
            orderBy: { end_date: 'desc' },
            select,
          })));

    if (!year) {
      throw new AppNotFoundException(ErrorCode.ANNUAL_REPORT_YEAR_NOT_FOUND);
    }
    return year;
  }
}
