/** Time zone used when a country has no `age_reference_timezone`. */
export const DEFAULT_AGE_TIMEZONE = 'America/Mexico_City';

/**
 * A date that may have gone through a JSON cache (Redis via Keyv serializes a
 * Prisma `Date` as an ISO string). Returns a valid Date, or null for null,
 * undefined, a non-date type or an unparsable value.
 */
export function toDateValue(
  value: Date | string | null | undefined,
): Date | null {
  // Tag check, not `instanceof`: a Date from another realm (structuredClone in
  // a vm context, a worker) is still a Date.
  if (Object.prototype.toString.call(value) === '[object Date]') {
    const date = value as Date;
    return Number.isNaN(date.getTime()) ? null : date;
  }
  if (typeof value !== 'string') {
    return null;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Whole years between `birthday` and `reference`, comparing the UTC calendar
 * date of both. `users.birthday` is `@db.Date` (a UTC-midnight instant), so
 * the UTC getters are the only ones that read the stored calendar date back
 * without drifting with the server time zone.
 *
 * Accepts the ISO string a cached Date turns into. Fails CLOSED on an
 * unreadable birthday: it answers 0 (the youngest age), so every minor gate
 * applies and analytics stay anonymous, instead of throwing a 500.
 *
 * The result is negative when the birthday is after the reference date.
 */
export function ageAt(birthday: Date | string, reference: Date): number {
  const born = toDateValue(birthday);
  if (!born) {
    return 0;
  }
  let age = reference.getUTCFullYear() - born.getUTCFullYear();
  const monthDiff = reference.getUTCMonth() - born.getUTCMonth();
  const dayDiff = reference.getUTCDate() - born.getUTCDate();

  if (monthDiff < 0 || (monthDiff === 0 && dayDiff < 0)) {
    age -= 1;
  }

  return age;
}

/**
 * The calendar date it is right now in `timeZone`, expressed as a UTC-midnight
 * Date so it can be fed straight into {@link ageAt}.
 */
const dateFormatters = new Map<string, Intl.DateTimeFormat>();

function dateFormatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = dateFormatters.get(timeZone);
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      });
    } catch {
      // Unknown IANA name: fall back to the default instead of failing the request.
      formatter =
        timeZone === DEFAULT_AGE_TIMEZONE
          ? new Intl.DateTimeFormat('en-US', {
              timeZone: DEFAULT_AGE_TIMEZONE,
              year: 'numeric',
              month: '2-digit',
              day: '2-digit',
            })
          : dateFormatterFor(DEFAULT_AGE_TIMEZONE);
    }
    dateFormatters.set(timeZone, formatter);
  }
  return formatter;
}

export function calendarDateIn(timeZone: string, at: Date = new Date()): Date {
  // One formatter per zone: building an Intl.DateTimeFormat costs far more
  // than formatting with it, and lists call this once per section and month.
  const parts = dateFormatterFor(timeZone).formatToParts(at);

  const read = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value);

  return new Date(Date.UTC(read('year'), read('month') - 1, read('day')));
}

/** Age today in the given time zone (the country's reference zone). */
export function ageToday(
  birthday: Date | string,
  timeZone: string,
  now: Date = new Date(),
): number {
  return ageAt(birthday, calendarDateIn(timeZone, now));
}

/** True when `birthday` is after today's calendar date in `timeZone`. */
export function isBirthdayInFuture(
  birthday: Date,
  timeZone: string,
  now: Date = new Date(),
): boolean {
  return birthday.getTime() > calendarDateIn(timeZone, now).getTime();
}

/**
 * Parses a strict `YYYY-MM-DD` calendar date into a UTC-midnight Date.
 * Returns null for a malformed or impossible date (2017-02-31).
 */
export function parseCalendarDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  const valid =
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day;
  return valid ? date : null;
}

/**
 * The calendar date (UTC-midnight Date) on which a person born on `birthday`
 * first reaches `age` per {@link ageAt}. A Feb-29 birthday in a non-leap target
 * year overflows to Mar-1 (`Date.UTC` rolls Feb-30 forward), which is exactly
 * the first day `ageAt` answers `>= age`. Returns null on an unreadable birthday.
 */
export function majorityDateOf(
  birthday: Date | string,
  age: number,
): Date | null {
  const born = toDateValue(birthday);
  if (!born) {
    return null;
  }
  return new Date(
    Date.UTC(
      born.getUTCFullYear() + age,
      born.getUTCMonth(),
      born.getUTCDate(),
    ),
  );
}

/**
 * True when today's calendar date in `timeZone` is within `noticeDays` of the
 * majority date (inclusive of the day `majority - noticeDays`) AND the person
 * is not of age yet. The window follows the person's calendar, not UTC.
 */
export function isInMajorityNoticeWindow(
  birthday: Date | string,
  ageOfMajority: number,
  timeZone: string,
  noticeDays: number,
  now: Date = new Date(),
): boolean {
  const majority = majorityDateOf(birthday, ageOfMajority);
  if (!majority) {
    return false;
  }
  const today = calendarDateIn(timeZone, now);
  const noticeStart = majority.getTime() - noticeDays * 24 * 60 * 60 * 1000;
  return today.getTime() >= noticeStart && today.getTime() < majority.getTime();
}
