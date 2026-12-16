import { DEFAULT_AGE_TIMEZONE, calendarDateIn } from '../common/age/age.util';

/**
 * Period maths shared by the quarterly and annual reports.
 *
 * One time zone (`America/Mexico_City`, the project default) defines "today"
 * and the instant a civil day starts. Every range is half-open: `[start, end)`
 * where `end` is the day AFTER the last day, so a timestamp on the last day
 * still counts. DATE columns (assignments, honors, ecclesiastical years) are
 * UTC midnights; timestamptz columns (activities) use the zoned instants.
 */

export const PERIODIC_REPORTS_TIMEZONE = DEFAULT_AGE_TIMEZONE;

const DAY_MS = 24 * 60 * 60 * 1000;

export type YearMonth = { year: number; month: number };

export interface ReportPeriod {
  /** First day, UTC midnight (compare against DATE columns). */
  startDate: Date;
  /** Last day (inclusive), UTC midnight. */
  endDate: Date;
  /** Day after the last day, UTC midnight: exclusive bound for DATE columns. */
  endExclusiveDate: Date;
  /** Local midnight of the first day: inclusive bound for timestamps. */
  startInstant: Date;
  /** Local midnight of the day after the last day: exclusive bound for timestamps. */
  endExclusiveInstant: Date;
  /** Calendar months touched by the period, oldest first. */
  months: YearMonth[];
}

export function addDaysUtc(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

/** Offset (ms) of `timeZone` from UTC at the instant `at`. */
const offsetFormatters = new Map<string, Intl.DateTimeFormat>();

function zoneOffsetMs(at: Date, timeZone: string): number {
  // One formatter per zone (building it is the expensive part).
  let formatter = offsetFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    offsetFormatters.set(timeZone, formatter);
  }
  const parts = formatter.formatToParts(at);
  const read = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value);
  const asUtc = Date.UTC(
    read('year'),
    read('month') - 1,
    read('day'),
    read('hour'),
    read('minute'),
    read('second'),
  );
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** The instant a civil day starts (00:00) in `timeZone`. */
export function startOfDayInTimeZone(
  year: number,
  month: number,
  day: number,
  timeZone: string = PERIODIC_REPORTS_TIMEZONE,
): Date {
  const guess = Date.UTC(year, month - 1, day);
  const first = guess - zoneOffsetMs(new Date(guess), timeZone);
  // A second pass settles days where the offset changes (DST).
  return new Date(guess - zoneOffsetMs(new Date(first), timeZone));
}

/** Today's civil date in the project time zone, as a UTC midnight. */
export function reportsToday(now: Date = new Date()): Date {
  return calendarDateIn(PERIODIC_REPORTS_TIMEZONE, now);
}

function monthsBetween(start: Date, end: Date): YearMonth[] {
  const months: YearMonth[] = [];
  let year = start.getUTCFullYear();
  let month = start.getUTCMonth() + 1;
  const lastKey = end.getUTCFullYear() * 12 + end.getUTCMonth();
  while (year * 12 + (month - 1) <= lastKey) {
    months.push({ year, month });
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return months;
}

/** Builds the period from its first and last day (UTC-midnight dates, inclusive). */
export function buildReportPeriod(
  startDate: Date,
  endDate: Date,
): ReportPeriod {
  const endExclusiveDate = addDaysUtc(endDate, 1);
  return {
    startDate,
    endDate,
    endExclusiveDate,
    startInstant: startOfDayInTimeZone(
      startDate.getUTCFullYear(),
      startDate.getUTCMonth() + 1,
      startDate.getUTCDate(),
    ),
    endExclusiveInstant: startOfDayInTimeZone(
      endExclusiveDate.getUTCFullYear(),
      endExclusiveDate.getUTCMonth() + 1,
      endExclusiveDate.getUTCDate(),
    ),
    months: monthsBetween(startDate, endDate),
  };
}

type YearBounds = { start_date: Date; end_date: Date };

/**
 * Quarter `quarter` (1-4) of an ecclesiastical year: Q1 is the three months
 * from `start_date`, Q2-Q4 follow three by three. The year is assumed to start
 * on day 1 of a month (Catalogs enforces it).
 */
export function ecclesiasticalQuarterPeriod(
  year: Pick<YearBounds, 'start_date'>,
  quarter: number,
): ReportPeriod {
  const startYear = year.start_date.getUTCFullYear();
  const startMonth = year.start_date.getUTCMonth() + (quarter - 1) * 3;
  return buildReportPeriod(
    new Date(Date.UTC(startYear, startMonth, 1)),
    new Date(Date.UTC(startYear, startMonth + 3, 0)),
  );
}

/** The four quarters of an ecclesiastical year, Q1 first. */
export function ecclesiasticalQuarters(
  year: Pick<YearBounds, 'start_date'>,
): { quarter: number; period: ReportPeriod }[] {
  return [1, 2, 3, 4].map((quarter) => ({
    quarter,
    period: ecclesiasticalQuarterPeriod(year, quarter),
  }));
}

/**
 * Quarter of `year` that contains `date` (UTC-midnight civil date), or null
 * when the date falls outside the year.
 */
export function ecclesiasticalQuarterOf(
  date: Date,
  year: YearBounds,
): number | null {
  if (
    date.getTime() < year.start_date.getTime() ||
    date.getTime() > year.end_date.getTime()
  ) {
    return null;
  }
  const monthsFromStart =
    (date.getUTCFullYear() - year.start_date.getUTCFullYear()) * 12 +
    (date.getUTCMonth() - year.start_date.getUTCMonth());
  return Math.floor(monthsFromStart / 3) + 1;
}

const QUARTER_PREFIX: Record<string, string> = {
  es: 'T',
  en: 'Q',
  fr: 'T',
  'pt-BR': 'T',
};

function shortMonthName(month: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' })
    .format(new Date(Date.UTC(2000, month - 1, 1)))
    .replace(/\.$/, '');
}

/**
 * "T1 2026 · ene – mar", or "T1 2026–2027 · oct – dic" when the
 * ecclesiastical year spans two calendar years.
 */
export function quarterLabel(
  year: YearBounds,
  quarter: number,
  locale: string = 'es',
): string {
  const startYear = year.start_date.getUTCFullYear();
  const endYear = year.end_date.getUTCFullYear();
  const yearLabel =
    startYear === endYear ? `${startYear}` : `${startYear}–${endYear}`;
  const { months } = ecclesiasticalQuarterPeriod(year, quarter);
  const first = months[0];
  const last = months[months.length - 1];
  const prefix = QUARTER_PREFIX[locale] ?? QUARTER_PREFIX.es;
  return `${prefix}${quarter} ${yearLabel} · ${shortMonthName(first.month, locale)} – ${shortMonthName(last.month, locale)}`;
}

/** The ecclesiastical year (DATE columns, UTC midnights) as a period. */
export function ecclesiasticalYearPeriod(year: {
  start_date: Date;
  end_date: Date;
}): ReportPeriod {
  return buildReportPeriod(year.start_date, year.end_date);
}

/**
 * True when the period ended more than `graceDays` days before `today`
 * (`periodEnd < today - graceDays`): the last monthly report had its window to
 * be submitted and the report can freeze.
 */
export function isPastGrace(
  periodEnd: Date,
  today: Date,
  graceDays: number,
): boolean {
  return periodEnd.getTime() < addDaysUtc(today, -graceDays).getTime();
}
