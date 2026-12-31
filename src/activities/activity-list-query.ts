import { AppBadRequestException } from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';

/** `include` value that adds `section_attendance` to each activity. */
export const ACTIVITY_INCLUDE_SECTION_ATTENDANCE = 'section_attendance';

const ACTIVITY_INCLUDE_VALUES: ReadonlySet<string> = new Set([
  ACTIVITY_INCLUDE_SECTION_ATTENDANCE,
]);

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar date in `YYYY-MM-DD`, or a 400. */
export function parseIsoDateParam(value: string): string {
  const match = ISO_DATE.exec(value);
  if (match) {
    const [, year, month, day] = match.map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (
      date.getUTCFullYear() === year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day
    ) {
      return value;
    }
  }
  throw new AppBadRequestException(ErrorCode.ACTIVITY_DATE_RANGE_INVALID);
}

/** Comma-separated `include`; unknown values are a 400. */
export function parseActivityInclude(value: string | undefined): {
  sectionAttendance: boolean;
} {
  const values = (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
  for (const item of values) {
    if (!ACTIVITY_INCLUDE_VALUES.has(item)) {
      throw new AppBadRequestException(ErrorCode.ACTIVITY_INCLUDE_INVALID);
    }
  }
  return {
    sectionAttendance: values.includes(ACTIVITY_INCLUDE_SECTION_ATTENDANCE),
  };
}

export interface ActivityListQuery {
  /** Inclusive first `activity_date`, YYYY-MM-DD. */
  from?: string;
  /** Inclusive last `activity_date`, YYYY-MM-DD. */
  to?: string;
  sectionAttendance: boolean;
}

/**
 * Validates the date range and `include` of the club activities list.
 * `include=section_attendance` needs both ends: its numbers are computed over
 * the members of `[from, to]`.
 */
export function parseActivityListQuery(raw: {
  from?: string;
  to?: string;
  include?: string;
}): ActivityListQuery {
  const from = raw.from === undefined ? undefined : parseIsoDateParam(raw.from);
  const to = raw.to === undefined ? undefined : parseIsoDateParam(raw.to);
  if (from !== undefined && to !== undefined && from > to) {
    throw new AppBadRequestException(ErrorCode.ACTIVITY_DATE_RANGE_INVALID);
  }
  const { sectionAttendance } = parseActivityInclude(raw.include);
  if (sectionAttendance && (from === undefined || to === undefined)) {
    throw new AppBadRequestException(
      ErrorCode.ACTIVITY_SECTION_ATTENDANCE_RANGE_REQUIRED,
    );
  }
  return { from, to, sectionAttendance };
}
