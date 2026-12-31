import {
  ACTIVITY_BOARD_ROLE_NAMES,
  activityVisibleToViewer,
  parseActivityAudience,
} from './activity-audience';
import {
  countSectionAttendance,
  participatingSectionIds,
  type ActivityParticipation,
} from '../reports/periodic-report-activities';
import {
  assignmentOverlaps,
  type PeriodAssignmentRow,
  type PeriodDateRange,
} from '../common/authorization/periodic-report-people';

const DAY_MS = 24 * 60 * 60 * 1000;
const BOARD_ROLES: ReadonlySet<string> = new Set(ACTIVITY_BOARD_ROLE_NAMES);

/** Attendance of one participating section in one activity. */
export interface SectionAttendance {
  club_section_id: number;
  /**
   * People of the section who attended (`countSectionAttendance`, the same
   * function the periodic reports use). Null when the roll was never taken.
   */
  present: number | null;
  /**
   * Members of the section on the activity date that the activity's audience
   * reaches. Null only when the activity has no `activity_date`.
   */
  expected: number | null;
}

/** The people of a section on the activity date, for `expected`. */
export interface SectionExpectedPeople {
  /** Distinct members whose assignment covers the activity date. */
  memberIds: ReadonlyArray<string>;
  /** Board members (directiva roles) of the section on that date. */
  boardIds: ReadonlySet<string>;
  /** Class of each member in the section's club type for that year. */
  classIdByUser: ReadonlyMap<string, number>;
}

/**
 * Members the activity's audience reaches, with the same rule that decides
 * whether a member sees the activity (`activityVisibleToViewer`): `all` reaches
 * everybody; `board` reaches the board; `classes` reaches the board and the
 * members whose class is listed.
 */
export function countExpectedMembers(
  activity: { audience?: string | null; classes?: unknown },
  people: SectionExpectedPeople,
): number {
  return people.memberIds.filter((userId) =>
    activityVisibleToViewer(activity, {
      isBoard: people.boardIds.has(userId),
      classId: people.classIdByUser.get(userId) ?? null,
    }),
  ).length;
}

/**
 * One entry per participating section (owner first, then active instances).
 * `periodMembersBySection` holds each section's members of the period used to
 * narrow joint activities; `expectedPeopleBySection` null leaves `expected`
 * null.
 */
export function buildSectionAttendance(
  activity: ActivityParticipation & {
    attendees: unknown;
    is_joint: boolean;
    audience?: string | null;
    classes?: unknown;
  },
  periodMembersBySection: ReadonlyMap<number, ReadonlySet<string>>,
  expectedPeopleBySection: ReadonlyMap<number, SectionExpectedPeople> | null,
): SectionAttendance[] {
  return participatingSectionIds(activity).map((sectionId) => {
    const people = expectedPeopleBySection?.get(sectionId);
    return {
      club_section_id: sectionId,
      present: countSectionAttendance({
        attendees: activity.attendees,
        isJoint: activity.is_joint,
        sectionMemberIds: periodMembersBySection.get(sectionId) ?? new Set(),
      }),
      expected: people ? countExpectedMembers(activity, people) : null,
    };
  });
}

/** Section members (distinct users) of each section whose assignment overlaps `range`. */
export function membersBySection(
  assignments: ReadonlyArray<PeriodAssignmentRow>,
  sectionIds: ReadonlyArray<number>,
  range: PeriodDateRange,
): Map<number, Set<string>> {
  const bySection = new Map<number, Set<string>>(
    sectionIds.map((id) => [id, new Set<string>()]),
  );
  for (const row of assignments) {
    if (row.club_section_id == null) continue;
    const users = bySection.get(row.club_section_id);
    if (users && assignmentOverlaps(row, range)) users.add(row.user_id);
  }
  return bySection;
}

/**
 * Attendee ids that a reader covering only `sectionIds` may see. Same
 * attribution as `present`: a joint activity credits an attendee to the
 * sections whose membership of the period includes them
 * (`countSectionAttendance`); a non-joint one belongs to its only section.
 * Keeps the order of `attendeeIds`.
 */
export function attendeesOfSections(
  activity: { is_joint: boolean },
  attendeeIds: ReadonlyArray<string>,
  sectionIds: ReadonlyArray<number>,
  assignments: ReadonlyArray<PeriodAssignmentRow>,
  range: PeriodDateRange,
): string[] {
  if (!activity.is_joint) return [...attendeeIds];
  const members = membersBySection(assignments, [...sectionIds], range);
  return attendeeIds.filter((id) =>
    sectionIds.some((sectionId) => members.get(sectionId)?.has(id)),
  );
}

/** Ecclesiastical years and enrollments needed to know a member's class on a date. */
export interface ClassIndex {
  years: ReadonlyArray<{ year_id: number; start_date: Date; end_date: Date }>;
  clubTypeBySection: ReadonlyMap<number, number>;
  /** `${year_id}:${club_type_id}` -> user -> class (newest enrollment wins). */
  classes: ReadonlyMap<string, ReadonlyMap<string, number>>;
}

/** Builds the index; pass enrollments newest first. */
export function buildClassIndex(
  years: ClassIndex['years'],
  sections: ReadonlyArray<{ club_section_id: number; club_type_id: number }>,
  enrollments: ReadonlyArray<{
    user_id: string;
    class_id: number;
    ecclesiastical_year_id: number;
    club_type_id: number;
  }>,
): ClassIndex {
  const classes = new Map<string, Map<string, number>>();
  for (const row of enrollments) {
    const key = `${row.ecclesiastical_year_id}:${row.club_type_id}`;
    const users = classes.get(key) ?? new Map<string, number>();
    if (!users.has(row.user_id)) users.set(row.user_id, row.class_id);
    classes.set(key, users);
  }
  return {
    years,
    clubTypeBySection: new Map(
      sections.map((row) => [row.club_section_id, row.club_type_id]),
    ),
    classes,
  };
}

/** Class of each member of the section's club type in the year containing `date`. */
export function classIdsOnDate(
  index: ClassIndex,
  sectionId: number,
  date: Date,
): ReadonlyMap<string, number> {
  const year = index.years.find(
    (row) =>
      row.start_date.getTime() <= date.getTime() &&
      row.end_date.getTime() >= date.getTime(),
  );
  const clubTypeId = index.clubTypeBySection.get(sectionId);
  if (!year || clubTypeId === undefined) return new Map();
  return index.classes.get(`${year.year_id}:${clubTypeId}`) ?? new Map();
}

/**
 * People of a section on one date: members whose assignment covers the date
 * (same rule as `findPeriodMemberIds` for a one-day period), the board among
 * them (activity board roles held that day) and their class.
 */
export function expectedPeopleOnDate(
  assignments: ReadonlyArray<PeriodAssignmentRow>,
  sectionId: number,
  date: Date,
  classIndex: ClassIndex | null,
): SectionExpectedPeople {
  const day: PeriodDateRange = {
    startDate: date,
    endExclusiveDate: new Date(date.getTime() + DAY_MS),
  };
  const members = new Set<string>();
  const board = new Set<string>();
  for (const row of assignments) {
    if (row.club_section_id !== sectionId || !assignmentOverlaps(row, day)) {
      continue;
    }
    members.add(row.user_id);
    if (row.role_name && BOARD_ROLES.has(row.role_name)) board.add(row.user_id);
  }
  return {
    memberIds: [...members],
    boardIds: board,
    classIdByUser: classIndex
      ? classIdsOnDate(classIndex, sectionId, date)
      : new Map(),
  };
}

/**
 * `section_attendance` of one activity from the assignments of its sections.
 * The list and the detail both call this, so they give the same `expected`
 * for the same activity. `presentRange` is the membership period that narrows
 * joint activities; `classIndex` is only needed for `classes` audiences.
 */
export function sectionAttendanceFromAssignments(
  activity: ActivityParticipation & {
    activity_date: Date | null;
    attendees: unknown;
    is_joint: boolean;
    audience?: string | null;
    classes?: unknown;
  },
  assignments: ReadonlyArray<PeriodAssignmentRow>,
  presentRange: PeriodDateRange,
  classIndex: ClassIndex | null,
): SectionAttendance[] {
  const sectionIds = participatingSectionIds(activity);
  const periodMembers = membersBySection(assignments, sectionIds, presentRange);
  const date = activity.activity_date;
  const useClasses = parseActivityAudience(activity.audience) === 'classes';
  const expected = date
    ? new Map(
        sectionIds.map((sectionId) => [
          sectionId,
          expectedPeopleOnDate(
            assignments,
            sectionId,
            date,
            useClasses ? classIndex : null,
          ),
        ]),
      )
    : null;
  return buildSectionAttendance(activity, periodMembers, expected);
}
