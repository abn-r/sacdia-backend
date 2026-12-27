import type { PrismaService } from '../prisma/prisma.service';
import { enrollmentOwesMonths } from './operating-sections';
import { ECCLESIASTICAL_YEAR_TIMEZONE } from '../common/services/ecclesiastical-year.service';
import { addDaysUtc, startOfDayInTimeZone } from './periodic-report-period';
import {
  territorySectionRefs,
  type TerritorySectionRow,
} from './report-territory-scope';

/** Same key, fallback and bounds as MonthlyReportsService.runAutoGeneration. */
export const MONTHLY_CUT_DAY_CONFIG_KEY = 'reports.auto_generate_day';
export const DEFAULT_MONTHLY_CUT_DAY = 5;

const DAY_MS = 24 * 60 * 60 * 1000;

export function parseMonthlyCutDay(raw: string | null | undefined): number {
  const parsed = raw == null ? DEFAULT_MONTHLY_CUT_DAY : Number(raw);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 28
    ? parsed
    : DEFAULT_MONTHLY_CUT_DAY;
}

export async function loadMonthlyCutDay(
  prisma: Pick<PrismaService, 'system_config'>,
): Promise<number> {
  const config = await prisma.system_config.findUnique({
    where: { config_key: MONTHLY_CUT_DAY_CONFIG_KEY },
    select: { config_value: true },
  });
  return parseMonthlyCutDay(config?.config_value);
}

/**
 * When a month's report is delivered. Regular months: `cutDay` of the next
 * month at 23:00 UTC (the auto-generation cutoff). The closing month of an
 * ecclesiastical year (the month that contains `end_date`): the start of
 * E + 1 in the year's time zone, when the year closes.
 */
export function monthlyCutAt(
  year: number,
  month: number,
  cutDay: number,
  closingYear?: { end_date: Date } | null,
): Date {
  if (closingYear) {
    const dayAfter = addDaysUtc(closingYear.end_date, 1);
    return startOfDayInTimeZone(
      dayAfter.getUTCFullYear(),
      dayAfter.getUTCMonth() + 1,
      dayAfter.getUTCDate(),
      ECCLESIASTICAL_YEAR_TIMEZONE,
    );
  }
  return new Date(Date.UTC(year, month, cutDay, 23, 0, 0, 0));
}

/** The month of `year` that contains the year's `end_date`. */
export function isClosingMonth(
  year: number,
  month: number,
  ecclesiasticalYear: { end_date: Date },
): boolean {
  return (
    ecclesiasticalYear.end_date.getUTCFullYear() === year &&
    ecclesiasticalYear.end_date.getUTCMonth() + 1 === month
  );
}

/**
 * Due instant of a month's report: the end of day E in the year's zone for
 * the closing month, the configured cut day of the next month otherwise.
 */
export function monthlyDueAt(
  year: number,
  month: number,
  cutDay: number,
  ecclesiasticalYear?: { end_date: Date } | null,
): Date {
  return monthlyCutAt(
    year,
    month,
    cutDay,
    ecclesiasticalYear && isClosingMonth(year, month, ecclesiasticalYear)
      ? ecclesiasticalYear
      : null,
  );
}

/**
 * Calendar day (`YYYY-MM-DD`) a month's report is due: `end_date` for the
 * closing month, the cut day of the next month otherwise. Clients show this
 * as-is, so a device outside the year's zone never shifts it to E + 1.
 */
export function monthlyDueDate(
  year: number,
  month: number,
  cutDay: number,
  ecclesiasticalYear?: { end_date: Date } | null,
): string {
  const day =
    ecclesiasticalYear && isClosingMonth(year, month, ecclesiasticalYear)
      ? ecclesiasticalYear.end_date
      : new Date(Date.UTC(year, month, cutDay));
  return day.toISOString().slice(0, 10);
}

export type MonthlyDeliveryState =
  'delivered' | 'empty' | 'late' | 'capture' | 'closed_undelivered';
export type MonthlyCaptureKind =
  'with_data' | 'empty' | 'not_opened' | 'generated';
export type MonthlyLateReason = 'enrollment_pending' | 'year_closed';
export type MonthlyDeliveredVia = 'cut' | 'year_end' | 'manual' | 'user';

export interface MonthlyStateInput {
  report: {
    status: string;
    has_club_data: boolean;
  } | null;
  enrollmentStatus: string | null;
  /** The ecclesiastical year of the month is already closed. */
  yearClosed: boolean;
  cutAt: Date;
  now: Date;
}

export interface MonthlyStateResult {
  state: MonthlyDeliveryState;
  capture_kind: MonthlyCaptureKind | null;
  days_late: number;
  late_reason: MonthlyLateReason | null;
}

/**
 * Visible state of a section's monthly report. A submitted report is
 * "delivered", or "empty" when the club captured nothing. Before the cut it is
 * in capture; after the cut, anything not submitted is late.
 */
export function resolveMonthlyState(
  input: MonthlyStateInput,
): MonthlyStateResult {
  const { report } = input;
  // Final state of an enrollment never validated: the year closed without
  // its report, which is not owed and never counts as late.
  if (report?.status === 'closed_undelivered') {
    return {
      state: 'closed_undelivered',
      capture_kind: null,
      days_late: 0,
      late_reason: null,
    };
  }
  if (report?.status === 'submitted') {
    return {
      state: report.has_club_data ? 'delivered' : 'empty',
      capture_kind: null,
      days_late: 0,
      late_reason: null,
    };
  }

  if (input.now.getTime() < input.cutAt.getTime()) {
    let kind: MonthlyCaptureKind;
    if (!report) kind = 'not_opened';
    else if (report.status === 'generated') kind = 'generated';
    else kind = report.has_club_data ? 'with_data' : 'empty';
    return {
      state: 'capture',
      capture_kind: kind,
      days_late: 0,
      late_reason: null,
    };
  }

  let lateReason: MonthlyLateReason | null = null;
  if (
    input.enrollmentStatus !== null &&
    input.enrollmentStatus !== 'active' &&
    input.enrollmentStatus !== 'closed'
  ) {
    lateReason = 'enrollment_pending';
  } else if (input.yearClosed) {
    lateReason = 'year_closed';
  }

  return {
    state: 'late',
    capture_kind: null,
    days_late: Math.floor(
      (input.now.getTime() - input.cutAt.getTime()) / DAY_MS,
    ),
    late_reason: lateReason,
  };
}

/** A year is closed once its end_date passed and it is no longer active. */
export function isYearClosed(
  year: { end_date: Date; active: boolean },
  now: Date,
): boolean {
  return !year.active && monthlyCutAt(0, 0, 0, year).getTime() <= now.getTime();
}

export interface MonthlyRowState extends MonthlyStateResult {
  section: TerritorySectionRow;
  enrollment_status: string | null;
  report: {
    monthly_report_id: string;
    status: string;
    has_club_data: boolean;
    submitted_at: Date | null;
    delivered_via: string | null;
  } | null;
}

export type MonthlySnapshotFigures = {
  member_count: number | null;
  activities_count: number | null;
};

/**
 * Whether a section adds to the monthly totals: only an enrolled one does. A
 * report of a section whose enrollment is pending or rejected stays in the
 * lists without adding to any total, like the panel home.
 */
export function countsInMonthlyTotals(
  row: Pick<MonthlyRowState, 'enrollment_status'>,
): boolean {
  return enrollmentOwesMonths(row.enrollment_status);
}

/** One section's monthly report for a month, as lists and details return it. */
export function buildMonthlyDeliveryRow(
  row: MonthlyRowState,
  cutAt: Date,
  atYearClose: boolean,
  figures?: MonthlySnapshotFigures,
) {
  const submitted = row.report?.status === 'submitted';
  return {
    ...territorySectionRefs(row.section),
    enrollment_status: row.enrollment_status,
    counts_in_totals: countsInMonthlyTotals(row),
    monthly_report_id: row.report?.monthly_report_id ?? null,
    status: row.report?.status ?? null,
    state: row.state,
    capture_kind: row.capture_kind,
    has_club_data: row.report?.has_club_data ?? false,
    cut_at: cutAt.toISOString(),
    at_year_close: atYearClose,
    days_late: row.days_late,
    late_reason: row.late_reason,
    delivered_at: submitted
      ? (row.report?.submitted_at?.toISOString() ?? null)
      : null,
    delivered_via: submitted
      ? ((row.report?.delivered_via ?? null) as MonthlyDeliveredVia | null)
      : null,
    member_count: figures?.member_count ?? null,
    activities_count: figures?.activities_count ?? null,
  };
}
