import {
  INVESTITURE_REQUEST_TIME_ZONE_FALLBACK,
  localCivilDay,
} from '../investiture-requests/ecclesiastical-year-local-day';

/**
 * Attendance opens with the day of the activity (its first day when it lasts
 * several), not at its start time: people arrive before it begins. The day is
 * read in the time zone of the club's local field. Without a date it is open.
 */
export function isBeforeActivityDay(
  activityDate: Date | null | undefined,
  timeZone: string | null | undefined,
  now: Date,
): boolean {
  if (!activityDate) return false;
  const today = localCivilDay(
    now,
    timeZone || INVESTITURE_REQUEST_TIME_ZONE_FALLBACK,
  );
  // `activity_date` is a date-only column: midnight UTC of the calendar day.
  return today < activityDate.toISOString().slice(0, 10);
}
