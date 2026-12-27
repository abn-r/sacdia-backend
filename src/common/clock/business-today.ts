import { calendarDateIn } from '../age/age.util';
import { ECCLESIASTICAL_YEAR_TIMEZONE } from '../services/ecclesiastical-year.service';

/**
 * Today as a DATE column stores it (midnight UTC of the calendar day), read in
 * the institutional time zone or in the given one.
 *
 * Never write or compare a DATE column with `new Date()`: from 18:00 in central
 * Mexico the UTC day is already tomorrow, so a role given that evening would
 * only start at midnight.
 */
export function businessToday(
  now: Date = new Date(),
  timeZone: string = ECCLESIASTICAL_YEAR_TIMEZONE,
): Date {
  return calendarDateIn(timeZone, now);
}
