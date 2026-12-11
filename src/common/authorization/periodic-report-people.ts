import type { PrismaService } from '../../prisma/prisma.service';
import { ClubRole } from './roles';
import {
  CLUB_DIRECTIVA_ROLES,
  directivaRoleOrder,
} from '../constants/club-directiva-roles';

/**
 * Who belonged to a club's sections during a report period (quarterly and
 * annual reports). Both queries are historical: an assignment counts when it
 * OVERLAPPED the period, active or already ended, so a past period keeps the
 * people it had. They live here because `club_role_assignments` predicates are
 * restricted to `src/common/authorization/`.
 */

/** Half-open range of DATE columns (UTC midnights): `[startDate, endExclusiveDate)`. */
export type PeriodDateRange = { startDate: Date; endExclusiveDate: Date };

export interface PeriodBoardMember {
  role: string;
  user_id: string;
  name: string;
  gender: string | null;
}

function overlapWhere(sectionIds: number[], range: PeriodDateRange) {
  return {
    club_section_id: { in: sectionIds },
    start_date: { lt: range.endExclusiveDate },
    AND: [
      // status is nullable; legacy rows without one are active members.
      { OR: [{ status: { in: ['active', 'ended'] } }, { status: null }] },
      { OR: [{ end_date: null }, { end_date: { gte: range.startDate } }] },
    ],
  };
}

/** One assignment of a section that overlaps a period. */
export interface PeriodAssignmentRow {
  user_id: string;
  club_section_id: number | null;
  /** DATE column, UTC midnight. */
  start_date: Date;
  end_date: Date | null;
  role_name: string | null;
}

/**
 * Every assignment of the sections that overlaps the period, active or
 * already ended (the members rule of the periodic reports). Callers narrow it
 * to a sub-range in memory with `assignmentOverlaps`, which applies the same
 * date rule, so one query serves several days of the period.
 */
export async function findPeriodAssignments(
  prisma: Pick<PrismaService, 'club_role_assignments'>,
  sectionIds: number[],
  range: PeriodDateRange,
): Promise<PeriodAssignmentRow[]> {
  if (sectionIds.length === 0) return [];
  const rows = await prisma.club_role_assignments.findMany({
    where: overlapWhere(sectionIds, range),
    select: {
      user_id: true,
      club_section_id: true,
      start_date: true,
      end_date: true,
      roles: { select: { role_name: true } },
    },
  });
  return rows.map((row) => ({
    user_id: row.user_id,
    club_section_id: row.club_section_id ?? null,
    start_date: row.start_date,
    end_date: row.end_date ?? null,
    // Optional chaining: test doubles of this query often omit the role.
    role_name:
      (row.roles as { role_name?: string } | undefined)?.role_name ?? null,
  }));
}

/**
 * In-memory twin of the date part of `overlapWhere` (the status part is
 * already applied by `findPeriodAssignments`): the assignment started before
 * the period ends and did not end before it starts.
 */
export function assignmentOverlaps(
  assignment: { start_date: Date | null; end_date: Date | null },
  range: PeriodDateRange,
): boolean {
  if (!assignment.start_date) return false;
  return (
    assignment.start_date.getTime() < range.endExclusiveDate.getTime() &&
    (assignment.end_date === null ||
      assignment.end_date.getTime() >= range.startDate.getTime())
  );
}

/** Distinct user ids with an assignment in the sections that overlaps the period. */
export async function findPeriodMemberIds(
  prisma: Pick<PrismaService, 'club_role_assignments'>,
  sectionIds: number[],
  range: PeriodDateRange,
): Promise<string[]> {
  const rows = await findPeriodAssignments(prisma, sectionIds, range);
  return [...new Set(rows.map((row) => row.user_id))];
}

/**
 * Directiva of the period: every board role held at any time during it, one
 * entry per person and role, in display order.
 */
export async function findPeriodBoard(
  prisma: Pick<PrismaService, 'club_role_assignments'>,
  sectionIds: number[],
  range: PeriodDateRange,
): Promise<PeriodBoardMember[]> {
  if (sectionIds.length === 0) return [];
  const assignments = await prisma.club_role_assignments.findMany({
    where: {
      ...overlapWhere(sectionIds, range),
      roles: { role_name: { in: [...CLUB_DIRECTIVA_ROLES] } },
    },
    include: {
      users: {
        select: {
          user_id: true,
          name: true,
          paternal_last_name: true,
          maternal_last_name: true,
          gender: true,
        },
      },
      roles: { select: { role_name: true } },
    },
  });

  const seen = new Set<string>();
  const board: PeriodBoardMember[] = [];
  for (const a of assignments) {
    const key = `${a.users.user_id}:${a.roles.role_name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    board.push({
      role: a.roles.role_name,
      user_id: a.users.user_id,
      name: [
        a.users.name,
        a.users.paternal_last_name,
        a.users.maternal_last_name,
      ]
        .filter(Boolean)
        .join(' '),
      gender: a.users.gender ?? null,
    });
  }
  board.sort((a, b) => directivaRoleOrder(a.role) - directivaRoleOrder(b.role));
  return board;
}

export interface PeriodStaffCount {
  counselors: number;
  instructors: number;
}

/**
 * Distinct people who held the counselor / instructor club role at any time
 * during the period (same overlap rule as the board). Someone holding both
 * roles counts once in each.
 */
export async function countPeriodStaff(
  prisma: Pick<PrismaService, 'club_role_assignments'>,
  sectionIds: number[],
  range: PeriodDateRange,
): Promise<PeriodStaffCount> {
  if (sectionIds.length === 0) return { counselors: 0, instructors: 0 };
  const rows = await prisma.club_role_assignments.findMany({
    where: {
      ...overlapWhere(sectionIds, range),
      roles: { role_name: { in: [ClubRole.COUNSELOR, ClubRole.INSTRUCTOR] } },
    },
    select: { user_id: true, roles: { select: { role_name: true } } },
  });
  const usersWith = (role: string) =>
    new Set(
      rows.filter((r) => r.roles.role_name === role).map((r) => r.user_id),
    ).size;
  return {
    counselors: usersWith(ClubRole.COUNSELOR),
    instructors: usersWith(ClubRole.INSTRUCTOR),
  };
}
