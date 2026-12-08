import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { FinanceAggregationService } from '../finances/finance-aggregation.service';
import type { FinanceTotals } from '../finances/finance-aggregation.service';
import {
  countPeriodStaff,
  findPeriodBoard,
  findPeriodMemberIds,
  type PeriodBoardMember,
  type PeriodStaffCount,
} from '../common/authorization/periodic-report-people';
import {
  aggregateMonthlyData,
  type PeriodicMonthlyAggregate,
} from './periodic-monthly-data';
import {
  PERIODIC_REPORTS_TIMEZONE,
  type ReportPeriod,
  type YearMonth,
} from './periodic-report-period';
import { calendarDateIn } from '../common/age/age.util';
import { AppNotFoundException } from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';

export const FREEZE_GRACE_CONFIG_KEY = 'reports.periodic_freeze_grace_days';
export const DEFAULT_FREEZE_GRACE_DAYS = 15;

/** Parses the grace-days config value; anything but a whole number >= 0 falls back to 15. */
export function parseFreezeGraceDays(raw: string | null | undefined): number {
  const parsed = Number(raw);
  return raw != null &&
    raw.trim() !== '' &&
    Number.isInteger(parsed) &&
    parsed >= 0
    ? parsed
    : DEFAULT_FREEZE_GRACE_DAYS;
}

export interface PeriodicHonorRow {
  user_id: string;
  validate: boolean;
  users: {
    user_id: string;
    name: string | null;
    paternal_last_name: string | null;
  };
}

/** The section a periodic report belongs to (embedded in `computed_data.section`). */
export interface PeriodicSectionInfo {
  club_section_id: number;
  club_type_id: number;
  /** `club_types.name`. */
  name: string;
}

/** Section row the periodic reports need: identity, owner club and start. */
export interface PeriodicSectionRow extends PeriodicSectionInfo {
  /** Derived column of the report rows (`club_sections.main_club_id`). */
  club_id: number;
  active: boolean;
  created_at: Date | null;
}

/**
 * Months of the period that apply to a section: the section has a monthly
 * report in the month (any status), or the month is not before the month the
 * section was created (civil month in the project time zone). A report in the
 * month always wins. Mirrors `monthly-band.ts` in sacdia-admin.
 */
export function resolveApplicableMonths(
  months: YearMonth[],
  reportedMonths: ReadonlySet<string>,
  sectionCreatedAt: Date | null,
): YearMonth[] {
  const created = sectionCreatedAt
    ? calendarDateIn(PERIODIC_REPORTS_TIMEZONE, sectionCreatedAt)
    : null;
  const createdKey = created
    ? created.getUTCFullYear() * 12 + created.getUTCMonth()
    : null;
  return months.filter(({ year, month }) => {
    if (reportedMonths.has(`${year}-${month}`)) return true;
    return createdKey === null || year * 12 + (month - 1) >= createdKey;
  });
}

/**
 * Whether a section gets a quarterly / annual report for a period: it has at
 * least one applicable month in the period AND it is active or has monthly
 * reports (any status) in the period, so a section disabled today keeps the
 * reports of the periods it worked.
 */
export function sectionOwesPeriodicReport(
  section: { active: boolean; created_at: Date | null },
  months: YearMonth[],
  reportedMonths: ReadonlySet<string>,
): boolean {
  if (
    resolveApplicableMonths(months, reportedMonths, section.created_at)
      .length === 0
  ) {
    return false;
  }
  return (
    section.active ||
    months.some(({ year, month }) => reportedMonths.has(`${year}-${month}`))
  );
}

/** One month of the period; figures are null when the section did not apply yet. */
export interface PeriodicFinanceMonth {
  year: number;
  month: number;
  applicable: boolean;
  income: number | null;
  expenses: number | null;
  net: number | null;
  transactions: number | null;
}

/** An activity of the period for the section (own or club-wide). */
export interface PeriodicActivityItem {
  activity_id: number;
  /** `activity_date`, YYYY-MM-DD. */
  date: string;
  name: string;
  /** `activities.is_joint`. */
  club_wide: boolean;
  /** Null when the activity has no attendee list. */
  attendees: number | null;
}

/** The figures both periodic reports share, computed over one period. */
export interface PeriodicBaseData {
  section: PeriodicSectionInfo;
  /** Months of the period that apply to the section. */
  monthsApplicable: YearMonth[];
  /** Cash on hand at the start of the period (closing balance minus period net). */
  openingBalance: number;
  sectionIds: number[];
  memberCount: number;
  directiva: PeriodBoardMember[];
  honors: PeriodicHonorRow[];
  activities: PeriodicActivityItem[];
  financeMonths: PeriodicFinanceMonth[];
  staff: PeriodStaffCount;
  finance: FinanceTotals;
  monthly: PeriodicMonthlyAggregate;
  /** Distinct camporees the section was registered in. */
  camporeesAttended: number;
}

/**
 * Computes the figures of quarterly and annual reports. A report belongs to
 * ONE club section: that section (`[sectionId]`) feeds every figure, and every
 * range is half-open.
 */
@Injectable()
export class PeriodicReportDataService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly financeAggregation: FinanceAggregationService,
  ) {}

  /** `reports.periodic_freeze_grace_days`, default 15 (invalid values fall back). */
  async getFreezeGraceDays(): Promise<number> {
    const config = await this.prisma.system_config.findUnique({
      where: { config_key: FREEZE_GRACE_CONFIG_KEY },
    });
    return parseFreezeGraceDays(config?.config_value);
  }

  /**
   * The section row a report needs. 404 when it does not exist or has no club
   * (`main_club_id` is nullable in the schema; a report needs its club).
   */
  async getSection(
    sectionId: number,
    notFoundCode: ErrorCode = ErrorCode.CLUB_SECTION_NOT_FOUND,
  ): Promise<PeriodicSectionRow> {
    const section = await this.prisma.club_sections.findUnique({
      where: { club_section_id: sectionId },
      select: {
        club_section_id: true,
        club_type_id: true,
        main_club_id: true,
        active: true,
        created_at: true,
        club_types: { select: { name: true } },
      },
    });
    if (!section || section.main_club_id === null) {
      throw new AppNotFoundException(notFoundCode);
    }
    return {
      club_section_id: section.club_section_id,
      club_type_id: section.club_type_id,
      name: section.club_types?.name ?? '',
      club_id: section.main_club_id,
      active: section.active,
      created_at: section.created_at,
    };
  }

  async compute(
    sectionId: number,
    period: ReportPeriod,
  ): Promise<PeriodicBaseData> {
    const section = await this.getSection(sectionId);
    const sectionIds = [sectionId];
    const range = {
      startDate: period.startDate,
      endExclusiveDate: period.endExclusiveDate,
    };

    const memberIds = await findPeriodMemberIds(this.prisma, sectionIds, range);
    const [
      directiva,
      honors,
      activities,
      finance,
      monthTotals,
      staff,
      monthly,
      camporees,
      reportedMonths,
    ] = await Promise.all([
      findPeriodBoard(this.prisma, sectionIds, range),
      this.getHonors(memberIds, period),
      this.getActivities(section, new Set(memberIds), period),
      this.financeAggregation.aggregate(sectionIds, {
        from: period.months[0],
        to: period.months[period.months.length - 1],
      }),
      this.financeAggregation.aggregateMonthTotals(
        sectionIds,
        period.months[0],
        period.months[period.months.length - 1],
      ),
      countPeriodStaff(this.prisma, sectionIds, range),
      this.getMonthlyData(sectionIds, period),
      this.countCamporees(sectionIds, period),
      this.getReportedMonthKeys(sectionIds, period),
    ]);

    const monthsApplicable = resolveApplicableMonths(
      period.months,
      reportedMonths,
      section.created_at,
    );
    const applicableKeys = new Set(
      monthsApplicable.map(({ year, month }) => `${year}-${month}`),
    );
    const totalsByMonth = new Map(
      monthTotals.map((t) => [`${t.year}-${t.month}`, t]),
    );
    const financeMonths = period.months.map(({ year, month }) => {
      const key = `${year}-${month}`;
      const totals = totalsByMonth.get(key);
      const applicable = applicableKeys.has(key);
      return {
        year,
        month,
        applicable,
        income: applicable ? (totals?.income ?? 0) : null,
        expenses: applicable ? (totals?.expenses ?? 0) : null,
        net: applicable ? (totals?.net ?? 0) : null,
        transactions: applicable ? (totals?.movements ?? 0) : null,
      };
    });

    return {
      section: {
        club_section_id: section.club_section_id,
        club_type_id: section.club_type_id,
        name: section.name,
      },
      monthsApplicable,
      openingBalance: finance.balance - finance.net,
      sectionIds,
      memberCount: memberIds.length,
      directiva,
      honors,
      activities,
      financeMonths,
      staff,
      finance,
      monthly,
      camporeesAttended: camporees,
    };
  }

  /**
   * `year-month` keys of the period's months in which the sections have a
   * monthly report of ANY status (the section existed and was expected to
   * report, whatever came of it).
   */
  async getReportedMonthKeys(
    sectionIds: number[],
    period: ReportPeriod,
  ): Promise<Set<string>> {
    if (sectionIds.length === 0) return new Set();
    const reports = await this.prisma.monthly_reports.findMany({
      where: {
        club_enrollment: { club_section_id: { in: sectionIds } },
        OR: period.months.map(({ year, month }) => ({ year, month })),
      },
      select: { year: true, month: true },
    });
    return new Set(reports.map((r) => `${r.year}-${r.month}`));
  }

  /**
   * `year-month` keys of the period's months with a monthly report (any
   * status), per section, for every section at once (crons, compliance and the
   * regeneration script).
   */
  async getReportedMonthKeysBySection(
    period: ReportPeriod,
  ): Promise<Map<number, Set<string>>> {
    const reports = await this.prisma.monthly_reports.findMany({
      where: { OR: period.months.map(({ year, month }) => ({ year, month })) },
      select: {
        year: true,
        month: true,
        club_enrollment: { select: { club_section_id: true } },
      },
    });
    const bySection = new Map<number, Set<string>>();
    for (const report of reports) {
      const sectionId = report.club_enrollment?.club_section_id;
      if (sectionId == null) continue;
      const keys = bySection.get(sectionId) ?? new Set<string>();
      keys.add(`${report.year}-${report.month}`);
      bySection.set(sectionId, keys);
    }
    return bySection;
  }

  private async getHonors(
    memberIds: string[],
    period: ReportPeriod,
  ): Promise<PeriodicHonorRow[]> {
    if (memberIds.length === 0) return [];
    return this.prisma.users_honors.findMany({
      where: {
        user_id: { in: memberIds },
        active: true,
        date: { gte: period.startDate, lt: period.endExclusiveDate },
      },
      select: {
        user_id: true,
        validate: true,
        users: {
          select: { user_id: true, name: true, paternal_last_name: true },
        },
      },
    });
  }

  /**
   * Active activities dated inside the period (`activity_date` is a DATE
   * column, so the UTC-midnight date bounds apply): the section's own plus the
   * club-wide (`is_joint`) ones another section of the same club created.
   * Recurring activities are already one `activities` row per occurrence
   * (`activity_series`), and `activity_instances` only records which sections
   * take part in a joint activity, so reading `activities` lists each event
   * once. Attendees of another section's club-wide activity are narrowed to
   * this section's members.
   */
  private async getActivities(
    section: PeriodicSectionRow,
    sectionMemberIds: ReadonlySet<string>,
    period: ReportPeriod,
  ): Promise<PeriodicActivityItem[]> {
    const rows = await this.prisma.activities.findMany({
      where: {
        active: true,
        activity_date: { gte: period.startDate, lt: period.endExclusiveDate },
        OR: [
          { club_section_id: section.club_section_id },
          {
            is_joint: true,
            club_sections: { is: { main_club_id: section.club_id } },
          },
        ],
      },
      select: {
        activity_id: true,
        activity_date: true,
        name: true,
        is_joint: true,
        attendees: true,
        club_section_id: true,
      },
      orderBy: [
        { activity_date: 'asc' },
        { name: 'asc' },
        { activity_id: 'asc' },
      ],
    });

    return rows.flatMap((row) => {
      if (!row.activity_date) return [];
      const ids = Array.isArray(row.attendees)
        ? row.attendees.filter(
            (id): id is string => typeof id === 'string' && id !== '',
          )
        : null;
      const own = row.club_section_id === section.club_section_id;
      return [
        {
          activity_id: row.activity_id,
          date: row.activity_date.toISOString().slice(0, 10),
          name: row.name,
          club_wide: row.is_joint,
          attendees: ids
            ? own
              ? ids.length
              : ids.filter((id) => sectionMemberIds.has(id)).length
            : null,
        },
      ];
    });
  }

  /** Submitted monthly reports of the section for the months of the period. */
  private async getMonthlyData(
    sectionIds: number[],
    period: ReportPeriod,
  ): Promise<PeriodicMonthlyAggregate> {
    if (sectionIds.length === 0) return aggregateMonthlyData([]);
    const reports = await this.prisma.monthly_reports.findMany({
      where: {
        status: 'submitted',
        club_enrollment: { club_section_id: { in: sectionIds } },
        OR: period.months.map(({ year, month }) => ({ year, month })),
      },
      select: {
        year: true,
        month: true,
        manual_data: {
          select: {
            planning_meetings: true,
            parent_meetings: true,
            youth_council_attendance: true,
            church_board_attendance: true,
            soul_target: true,
            baptized_this_month: true,
            total_baptized: true,
            club_participation_description: true,
            community_service_description: true,
            certificates_delivered: true,
          },
        },
      },
    });
    return aggregateMonthlyData(reports);
  }

  /**
   * Distinct months of the period with at least one monthly report that is not
   * a draft (generated or submitted) in the section.
   */
  async countReportedMonths(
    sectionIds: number[],
    period: ReportPeriod,
  ): Promise<number> {
    if (sectionIds.length === 0) return 0;
    const reports = await this.prisma.monthly_reports.findMany({
      where: {
        status: { not: 'draft' },
        club_enrollment: { club_section_id: { in: sectionIds } },
        OR: period.months.map(({ year, month }) => ({ year, month })),
      },
      select: { month: true, year: true },
    });
    return new Set(reports.map((r) => `${r.year}-${r.month}`)).size;
  }

  /**
   * Distinct local + union camporees (active) whose start date falls inside
   * the period and in which the section holds an active
   * registration (`registered` or `approved`; rejected and cancelled do not
   * count).
   */
  private async countCamporees(
    sectionIds: number[],
    period: ReportPeriod,
  ): Promise<number> {
    if (sectionIds.length === 0) return 0;
    const dates = {
      active: true,
      start_date: { gte: period.startDate, lt: period.endExclusiveDate },
    };
    const rows = await this.prisma.camporee_clubs.findMany({
      where: {
        club_section_id: { in: sectionIds },
        active: true,
        status: { in: ['registered', 'approved'] },
        OR: [
          { local_camporees: { is: dates } },
          { union_camporees: { is: dates } },
        ],
      },
      select: { camporee_id: true, union_camporee_id: true },
    });
    return new Set(
      rows.map((row) =>
        row.camporee_id !== null
          ? `local:${row.camporee_id}`
          : `union:${row.union_camporee_id}`,
      ),
    ).size;
  }
}
