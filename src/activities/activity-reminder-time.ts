import { isIanaTimezone } from '../common/validators/iana-timezone.validator';
import { ACTIVITY_SERIES_TIMEZONE } from './activity-series-dates';

/**
 * Minutes from `now` until the activity starts, negative once it has started
 * and NaN when `activityTime` is not a time. `activity_date` and
 * `activity_time` are what the club typed, so both are read in the time zone of
 * its local field, never in the server's.
 */
export function minutesUntilActivity(
  activityDate: Date,
  activityTime: string,
  timeZone: string | null | undefined,
  now: Date,
): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: isIanaTimezone(timeZone) ? timeZone : ACTIVITY_SERIES_TIMEZONE,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(now);
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);
  const localNow = Date.UTC(
    read('year'),
    read('month') - 1,
    read('day'),
    read('hour'),
    read('minute'),
  );

  const [hours, minutes] = activityTime.split(':').map(Number);
  // `activity_date` is a date-only column: midnight UTC of the calendar day.
  return (activityDate.getTime() - localNow) / 60_000 + hours * 60 + minutes;
}
