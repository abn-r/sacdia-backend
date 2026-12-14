import { calendarDateIn } from '../age/age.util';

/**
 * The calendar month before the civil date of `at` in `timeZone`. Monthly
 * crons that fire at 00:00 of the 1st in the ecclesiastical-year zone must read
 * the month there: at 00:05 UTC on the 1st it is still the previous day in
 * Mexico City.
 */
export function previousMonthInTimeZone(
  at: Date,
  timeZone: string,
): { year: number; month: number } {
  const today = calendarDateIn(timeZone, at);
  const month = today.getUTCMonth() + 1;
  const year = today.getUTCFullYear();
  return month === 1
    ? { year: year - 1, month: 12 }
    : { year, month: month - 1 };
}

/** Calendar month of the civil date of `at` in `timeZone`. */
export function currentMonthInTimeZone(
  at: Date,
  timeZone: string,
): { year: number; month: number } {
  const today = calendarDateIn(timeZone, at);
  return { year: today.getUTCFullYear(), month: today.getUTCMonth() + 1 };
}
