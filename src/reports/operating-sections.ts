import type { PrismaService } from '../prisma/prisma.service';
import type { YearMonth } from './periodic-report-period';
import { resolveApplicableMonths } from './periodic-report-data.service';
import { rememberReference } from '../common/reference-data/reference-memory';

/**
 * Enrollment statuses that owe the monthly reports of their year. Pending or
 * rejected enrollments owe nothing unless a report of the month exists, which
 * the year closing turns into `closed_undelivered`, never into late.
 */
export const OWING_ENROLLMENT_STATUSES = ['active', 'closed'];

export function enrollmentOwesMonths(status: string | null | undefined) {
  return status != null && OWING_ENROLLMENT_STATUSES.includes(status);
}

function monthKey({ year, month }: YearMonth): string {
  return `${year}-${month}`;
}

type OperatingPrisma = Pick<
  PrismaService,
  'ecclesiastical_years' | 'club_enrollments' | 'monthly_reports'
>;

/**
 * Sections that operate in each month, keyed `year-month`: an enrollment of
 * the month's ecclesiastical year that owes reports, or a monthly report of
 * the month whatever its enrollment status. The universe of the monthly
 * delivery, shared by the periodic reports and Member of the month.
 */
export async function loadOperatingSections(
  prisma: OperatingPrisma,
  sectionIds: number[],
  months: YearMonth[],
): Promise<Map<string, Set<number>>> {
  return (await loadMonthCoverage(prisma, sectionIds, months)).operating;
}

/**
 * Months each section owes in `months`, in order: the section operates the
 * month and the month applies to it (not before its creation, unless it has
 * a report there). Same rule as the periodic rows of the delivery screen. A
 * section owes a quarterly or annual report when it owes one of its months.
 */
export async function loadOwedMonths(
  prisma: OperatingPrisma,
  sections: { club_section_id: number; created_at: Date | null }[],
  months: YearMonth[],
): Promise<Map<number, YearMonth[]>> {
  const owed = new Map<number, YearMonth[]>();
  if (sections.length === 0 || months.length === 0) return owed;
  const { operating, reported } = await loadMonthCoverage(
    prisma,
    sections.map((s) => s.club_section_id),
    months,
  );
  for (const section of sections) {
    const id = section.club_section_id;
    const sectionMonths = owedMonthsOf(months, {
      createdAt: section.created_at,
      reported: reported.get(id) ?? new Set<string>(),
      operatesMonth: (m) => operating.get(monthKey(m))?.has(id) ?? false,
    });
    if (sectionMonths.length > 0) owed.set(id, sectionMonths);
  }
  return owed;
}

/**
 * The months of `months` a section owes, in order: the month applies to it
 * (not before its creation, unless it has a report there) and it operates the
 * month (an owing enrollment of the month's year, or a report of the month).
 * The single rule behind `loadOwedMonths` and the periodic rows of the
 * delivery screen, which already hold the enrollment and the reports.
 */
export function owedMonthsOf(
  months: YearMonth[],
  section: {
    createdAt: Date | null;
    /** `year-month` keys with a monthly report of the section. */
    reported: ReadonlySet<string>;
    operatesMonth: (month: YearMonth) => boolean;
  },
): YearMonth[] {
  return resolveApplicableMonths(
    months,
    section.reported,
    section.createdAt,
  ).filter(
    (m) => section.reported.has(monthKey(m)) || section.operatesMonth(m),
  );
}

/** Whether `owedMonths` (from `loadOwedMonths`) includes a month of the period. */
export function owesPeriod(
  owedMonths: YearMonth[] | undefined,
  periodMonths: YearMonth[],
): boolean {
  if (!owedMonths || owedMonths.length === 0) return false;
  const period = new Set(periodMonths.map(monthKey));
  return owedMonths.some((m) => period.has(monthKey(m)));
}

async function loadMonthCoverage(
  prisma: OperatingPrisma,
  sectionIds: number[],
  months: YearMonth[],
): Promise<{
  operating: Map<string, Set<number>>;
  /** `year-month` keys with a monthly report (any status), per section. */
  reported: Map<number, Set<string>>;
}> {
  const operating = new Map<string, Set<number>>(
    months.map((m) => [monthKey(m), new Set<number>()]),
  );
  const reported = new Map<number, Set<string>>();
  if (sectionIds.length === 0 || months.length === 0) {
    return { operating, reported };
  }

  const firstDays = months.map((m) => Date.UTC(m.year, m.month - 1, 1));
  const from = new Date(Math.min(...firstDays));
  const to = new Date(Math.max(...firstDays));
  const years = await rememberReference(
    prisma,
    'years',
    `overlapping:${from.toISOString()}:${to.toISOString()}`,
    () =>
      prisma.ecclesiastical_years.findMany({
        where: { start_date: { lte: to }, end_date: { gte: from } },
        select: { year_id: true, start_date: true, end_date: true },
      }),
  );

  const [enrollments, reports] = await Promise.all([
    years.length === 0
      ? Promise.resolve([])
      : prisma.club_enrollments.findMany({
          where: {
            club_section_id: { in: sectionIds },
            ecclesiastical_year_id: { in: years.map((y) => y.year_id) },
            status: { in: OWING_ENROLLMENT_STATUSES },
          },
          select: { club_section_id: true, ecclesiastical_year_id: true },
        }),
    prisma.monthly_reports.findMany({
      where: {
        club_enrollment: { club_section_id: { in: sectionIds } },
        OR: months.map(({ year, month }) => ({ year, month })),
      },
      select: {
        year: true,
        month: true,
        club_enrollment: { select: { club_section_id: true } },
      },
    }),
  ]);

  const enrolledByYear = new Map<number, Set<number>>();
  for (const row of enrollments) {
    const set = enrolledByYear.get(row.ecclesiastical_year_id) ?? new Set();
    set.add(row.club_section_id);
    enrolledByYear.set(row.ecclesiastical_year_id, set);
  }

  months.forEach((m, index) => {
    // Same pick as the monthly delivery: the latest year covering day 1.
    const year = years
      .filter(
        (y) =>
          y.start_date.getTime() <= firstDays[index] &&
          y.end_date.getTime() >= firstDays[index],
      )
      .sort((a, b) => b.start_date.getTime() - a.start_date.getTime())[0];
    const set = operating.get(monthKey(m))!;
    enrolledByYear.get(year?.year_id ?? -1)?.forEach((id) => set.add(id));
  });
  for (const report of reports) {
    const sectionId = report.club_enrollment.club_section_id;
    const key = monthKey(report);
    if (!operating.has(key)) continue;
    operating.get(key)!.add(sectionId);
    const keys = reported.get(sectionId) ?? new Set<string>();
    keys.add(key);
    reported.set(sectionId, keys);
  }
  return { operating, reported };
}
