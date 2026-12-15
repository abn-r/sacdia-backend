import { calendarDateIn } from '../common/age/age.util';
import { ECCLESIASTICAL_YEAR_TIMEZONE } from '../common/services/ecclesiastical-year.service';
import type { PrismaService } from '../prisma/prisma.service';
import {
  addDaysUtc,
  startOfDayInTimeZone,
} from '../reports/periodic-report-period';

const DAY_MS = 24 * 60 * 60 * 1000;

export type YearBounds = {
  year_id: number;
  start_date: Date;
  end_date: Date;
};

/** Today's civil date in the ecclesiastical-year zone, as a UTC midnight. */
export function ecclesiasticalToday(now: Date = new Date()): Date {
  return calendarDateIn(ECCLESIASTICAL_YEAR_TIMEZONE, now);
}

/** E + 1: the first day after the year (a UTC midnight, like `end_date`). */
export function dayAfterYear(year: Pick<YearBounds, 'end_date'>): Date {
  return addDaysUtc(year.end_date, 1);
}

/**
 * The instant the year closes: 00:00 of E + 1 in the ecclesiastical-year
 * zone (the end of its last day, "23:59" in the panel).
 */
export function yearClosesAt(year: Pick<YearBounds, 'end_date'>): Date {
  const next = dayAfterYear(year);
  return startOfDayInTimeZone(
    next.getUTCFullYear(),
    next.getUTCMonth() + 1,
    next.getUTCDate(),
    ECCLESIASTICAL_YEAR_TIMEZONE,
  );
}

/** Whole days from today to E: 0 on the last day, negative once it passed. */
export function daysUntilYearEnd(
  year: Pick<YearBounds, 'end_date'>,
  now: Date = new Date(),
): number {
  return Math.round(
    (year.end_date.getTime() - ecclesiasticalToday(now).getTime()) / DAY_MS,
  );
}

/** Calendar months of the year, oldest first (`start_date` to `end_date`). */
export function yearMonths(
  year: Pick<YearBounds, 'start_date' | 'end_date'>,
): { year: number; month: number }[] {
  const months: { year: number; month: number }[] = [];
  let y = year.start_date.getUTCFullYear();
  let m = year.start_date.getUTCMonth() + 1;
  const last =
    year.end_date.getUTCFullYear() * 12 + year.end_date.getUTCMonth();
  while (y * 12 + (m - 1) <= last) {
    months.push({ year: y, month: m });
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return months;
}

/**
 * Years whose last day already ended (E < today in the ecclesiastical zone)
 * and that have no completed closing, oldest first. A year deactivated by
 * hand in Catalogs is closed too.
 */
export async function findYearsDueForClosing(
  prisma: Pick<PrismaService, 'ecclesiastical_years' | 'year_end_closures'>,
  now: Date = new Date(),
): Promise<(YearBounds & { active: boolean })[]> {
  const ended = await prisma.ecclesiastical_years.findMany({
    where: { end_date: { lt: ecclesiasticalToday(now) } },
    orderBy: { end_date: 'asc' },
    select: { year_id: true, start_date: true, end_date: true, active: true },
  });
  if (ended.length === 0) return [];
  const completed = await prisma.year_end_closures.findMany({
    where: {
      year_id: { in: ended.map((year) => year.year_id) },
      status: 'completed',
    },
    select: { year_id: true },
  });
  const done = new Set(completed.map((row) => row.year_id));
  return ended.filter((year) => !done.has(year.year_id));
}
