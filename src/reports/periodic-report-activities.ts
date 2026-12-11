import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { PeriodDateRange } from '../common/authorization/periodic-report-people';

/**
 * Activities of a section in a period and how many of the section's people
 * attended each one. The periodic reports (quarterly / annual) and the
 * activities panel both read these helpers, so the two always give the same
 * number for the same activity, section and period.
 *
 * Rules:
 * - A section takes part in an activity when it owns it
 *   (`activities.club_section_id`) or has an ACTIVE `activity_instances` row.
 * - The period is decided by `activity_date` only (the start date).
 * - Attendance of a non-joint activity counts every non-empty id of
 *   `attendees`. Attendance of a joint activity («Con todo el club») counts,
 *   for EVERY section (the owner included), only the ids that belong to that
 *   section's members of the period.
 * - `null` means the roll was never taken (`attendees` is not an array);
 *   `[]` means it was taken and nobody came (0).
 */

/** An activity of the period for the section (own or joint it takes part in). */
export interface PeriodicActivityItem {
  activity_id: number;
  /** `activity_date`, YYYY-MM-DD. */
  date: string;
  name: string;
  /** `activities.is_joint`. */
  club_wide: boolean;
  /** Null when the activity has no attendee list. */
  attendees: number | null;
}

/** Non-empty attendee ids, or null when the roll was never taken. */
export function attendeeIdsOf(attendees: unknown): string[] | null {
  if (!Array.isArray(attendees)) return null;
  return attendees.filter(
    (id): id is string => typeof id === 'string' && id !== '',
  );
}

/**
 * How many people of a section attended an activity. `null` when the roll was
 * never taken. Non-joint: every listed id. Joint: only the ids in
 * `sectionMemberIds` (the section's members of the period).
 */
export function countSectionAttendance(input: {
  attendees: unknown;
  isJoint: boolean;
  sectionMemberIds: ReadonlySet<string>;
}): number | null {
  const ids = attendeeIdsOf(input.attendees);
  if (ids === null) return null;
  if (!input.isJoint) return ids.length;
  return ids.filter((id) => input.sectionMemberIds.has(id)).length;
}

/** The ownership / participation columns of an activity. */
export interface ActivityParticipation {
  club_section_id: number | null;
  activity_instances?: ReadonlyArray<{
    club_section_id: number | null;
    /** Missing means the caller already filtered to active instances. */
    active?: boolean | null;
  }>;
}

/** Sections taking part in an activity: the owner first, then active instances. */
export function participatingSectionIds(
  activity: ActivityParticipation,
): number[] {
  const ids = new Set<number>();
  if (activity.club_section_id != null) ids.add(activity.club_section_id);
  for (const instance of activity.activity_instances ?? []) {
    if (instance.active === false || instance.club_section_id == null) continue;
    ids.add(instance.club_section_id);
  }
  return [...ids];
}

/** Whether `sectionId` takes part in the activity (owner or active instance). */
export function sectionTakesPart(
  activity: ActivityParticipation,
  sectionId: number,
): boolean {
  return participatingSectionIds(activity).includes(sectionId);
}

/** `where` of the activities a section takes part in (owner or active instance). */
export function sectionParticipationWhere(
  sectionId: number,
): Prisma.activitiesWhereInput {
  return {
    OR: [
      { club_section_id: sectionId },
      {
        activity_instances: {
          some: { club_section_id: sectionId, active: true },
        },
      },
    ],
  };
}

/**
 * `where` of the activities that START inside a half-open period
 * (`activity_date` is a DATE column, so UTC-midnight bounds apply).
 */
export function activityDateRangeWhere(
  range: PeriodDateRange,
): Prisma.activitiesWhereInput {
  return {
    activity_date: { gte: range.startDate, lt: range.endExclusiveDate },
  };
}

/** `where` of the report: active activities of the period the section takes part in. */
export function sectionPeriodActivitiesWhere(
  sectionId: number,
  range: PeriodDateRange,
): Prisma.activitiesWhereInput {
  return {
    active: true,
    ...activityDateRangeWhere(range),
    ...sectionParticipationWhere(sectionId),
  };
}

export interface SectionPeriodActivityRow {
  activity_id: number;
  activity_date: Date | null;
  name: string;
  is_joint: boolean;
  attendees: unknown;
  club_section_id: number | null;
}

/**
 * Active activities of the period the section takes part in, ordered by
 * date, name and id. Recurring activities are already one row per occurrence
 * (`activity_series`), so each event is listed once.
 */
export async function findSectionPeriodActivities(
  prisma: Pick<PrismaService, 'activities'>,
  sectionId: number,
  range: PeriodDateRange,
): Promise<SectionPeriodActivityRow[]> {
  return prisma.activities.findMany({
    where: sectionPeriodActivitiesWhere(sectionId, range),
    select: {
      activity_id: true,
      activity_date: true,
      name: true,
      is_joint: true,
      attendees: true,
      club_section_id: true,
    },
    orderBy: [
      { activity_date: 'asc' },
      { name: 'asc' },
      { activity_id: 'asc' },
    ],
  });
}

/** Report items of the rows; rows without a date are dropped. */
export function toPeriodicActivityItems(
  rows: ReadonlyArray<SectionPeriodActivityRow>,
  sectionMemberIds: ReadonlySet<string>,
): PeriodicActivityItem[] {
  return rows.flatMap((row) => {
    if (!row.activity_date) return [];
    return [
      {
        activity_id: row.activity_id,
        date: row.activity_date.toISOString().slice(0, 10),
        name: row.name,
        club_wide: row.is_joint,
        attendees: countSectionAttendance({
          attendees: row.attendees,
          isJoint: row.is_joint,
          sectionMemberIds,
        }),
      },
    ];
  });
}
