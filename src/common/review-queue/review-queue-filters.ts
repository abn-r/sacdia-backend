import { Prisma } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import {
  accentInsensitiveMatchSql,
  searchTokens,
} from '../search/accent-insensitive';

/**
 * Filters shared by the specialty/class review queues (pending list, resolved
 * list and the instructor proposals list). All of them are optional and all of
 * them are resolved by the database, never in memory.
 */
export type ReviewQueueFilters = {
  /** Free text: member name, honor name, class or module name. */
  q?: string;
  local_field_id?: number;
  club_id?: number;
  club_type_id?: number;
};

export const REVIEW_QUEUE_SEARCH_MAX_LENGTH = 100;

/** Trimmed, bounded free text; `undefined` when blank. */
export function normalizeReviewSearch(q?: string | null): string | undefined {
  const value = q?.trim().slice(0, REVIEW_QUEUE_SEARCH_MAX_LENGTH);
  return value ? value : undefined;
}

export function hasClubFilter(filters?: ReviewQueueFilters): boolean {
  return (
    filters?.local_field_id !== undefined ||
    filters?.club_id !== undefined ||
    filters?.club_type_id !== undefined
  );
}

/**
 * One active club assignment of a member that lies inside the actor's section
 * scope (`undefined` = no scope limit) AND matches the club filters. Scope and
 * filters must hold for the SAME assignment, so they share one `some`.
 */
export function activeAssignmentWhere(
  scopedClubSectionIds?: number[],
  filters?: ReviewQueueFilters,
): Prisma.club_role_assignmentsWhereInput {
  const clubSections: Prisma.club_sectionsWhereInput = {
    ...(filters?.club_type_id !== undefined
      ? { club_type_id: filters.club_type_id }
      : {}),
    ...(filters?.club_id !== undefined
      ? { main_club_id: filters.club_id }
      : {}),
    ...(filters?.local_field_id !== undefined
      ? { clubs: { local_field_id: filters.local_field_id } }
      : {}),
  };
  return {
    active: true,
    status: 'active',
    ...(scopedClubSectionIds !== undefined
      ? { club_section_id: { in: scopedClubSectionIds } }
      : {}),
    ...(Object.keys(clubSections).length > 0
      ? { club_sections: clubSections }
      : {}),
  };
}

/**
 * `users` clause of a member: active assignment in scope + club filters.
 * Empty (no restriction) when there is neither scope nor club filter.
 */
export function memberAssignmentWhere(
  scopedClubSectionIds?: number[],
  filters?: ReviewQueueFilters,
): { users?: Prisma.usersWhereInput } {
  if (scopedClubSectionIds === undefined && !hasClubFilter(filters)) {
    return {};
  }
  return {
    users: {
      club_role_assignments: {
        some: activeAssignmentWhere(scopedClubSectionIds, filters),
      },
    },
  };
}

/**
 * Ids matched by the free-text search, per kind of queue row. The match ignores
 * case and accents (`foldedColumnSql`, no `unaccent`): Prisma `contains` only
 * folds ASCII, so «guia» would not find «Guía». Each list is one SQL read and
 * the queue filters by `IN (...)` in the database; the page is never filtered
 * in memory.
 */
export type SearchMatches = {
  honor?: { userIds: string[]; honorIds: number[] };
  class?: { userIds: string[]; classIds: number[]; moduleIds: number[] };
};

export type SearchKind = 'honor' | 'class';

const MEMBER_NAME_COLUMNS = [
  'u.name',
  'u.paternal_last_name',
  'u.maternal_last_name',
] as const;

/**
 * Resolves `q` (every word must match, in any name column of the same row)
 * against members that hold rows of the kind, honors, classes and modules.
 * `undefined` when there is no search.
 */
export async function resolveSearchMatches(
  prisma: Pick<PrismaService, '$queryRaw'>,
  q: string | undefined,
  kinds: readonly SearchKind[],
): Promise<SearchMatches | undefined> {
  const tokens = searchTokens(q);
  if (tokens.length === 0) return undefined;

  const members = (table: 'users_honors' | 'class_section_progress') =>
    prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT u.user_id AS id FROM users u
      WHERE EXISTS (
        SELECT 1 FROM ${Prisma.raw(table)} r
        WHERE r.user_id = u.user_id AND r.active = TRUE
      ) AND ${accentInsensitiveMatchSql(MEMBER_NAME_COLUMNS, tokens)}`);
  const catalog = (table: 'honors' | 'classes' | 'class_modules') =>
    prisma.$queryRaw<{ id: number }[]>(Prisma.sql`
      SELECT c.${Prisma.raw(
        table === 'honors'
          ? 'honor_id'
          : table === 'classes'
            ? 'class_id'
            : 'module_id',
      )} AS id FROM ${Prisma.raw(table)} c
      WHERE ${accentInsensitiveMatchSql(['c.name'], tokens)}`);

  const matches: SearchMatches = {};
  const work: Promise<void>[] = [];
  if (kinds.includes('honor')) {
    work.push(
      Promise.all([members('users_honors'), catalog('honors')]).then(
        ([users, honors]) => {
          matches.honor = {
            userIds: users.map((row) => row.id),
            honorIds: honors.map((row) => Number(row.id)),
          };
        },
      ),
    );
  }
  if (kinds.includes('class')) {
    work.push(
      Promise.all([
        members('class_section_progress'),
        catalog('classes'),
        catalog('class_modules'),
      ]).then(([users, classes, modules]) => {
        matches.class = {
          userIds: users.map((row) => row.id),
          classIds: classes.map((row) => Number(row.id)),
          moduleIds: modules.map((row) => Number(row.id)),
        };
      }),
    );
  }
  await Promise.all(work);
  return matches;
}

// ─── Member club lookup ──────────────────────────────────────────────────────

/** Club of a member, from the active assignment that put the item in scope. */
export type MemberClub = {
  club_section_id: number | null;
  club_id: number | null;
  club_name: string | null;
  /** Club type of the section (e.g. Conquistadores). */
  club_type: { id: number; name: string } | null;
  local_field: { id: number; name: string } | null;
};

export const NO_MEMBER_CLUB: MemberClub = {
  club_section_id: null,
  club_id: null,
  club_name: null,
  club_type: null,
  local_field: null,
};

/**
 * One batched read for a whole page: the latest active assignment of each
 * member that is inside the scope and matches the club filters.
 */
export async function resolveMemberClubs(
  prisma: Pick<PrismaService, 'club_role_assignments'>,
  userIds: string[],
  scopedClubSectionIds?: number[],
  filters?: ReviewQueueFilters,
): Promise<Map<string, MemberClub>> {
  const uniqueUserIds = [...new Set(userIds)];
  if (uniqueUserIds.length === 0 || scopedClubSectionIds?.length === 0) {
    return new Map();
  }

  const assignments = await prisma.club_role_assignments.findMany({
    where: {
      user_id: { in: uniqueUserIds },
      ...(scopedClubSectionIds === undefined
        ? { club_section_id: { not: null } }
        : {}),
      ...activeAssignmentWhere(scopedClubSectionIds, filters),
    },
    orderBy: { start_date: 'desc' },
    select: {
      user_id: true,
      club_section_id: true,
      club_sections: {
        select: {
          club_type_id: true,
          club_types: { select: { name: true } },
          clubs: {
            select: {
              club_id: true,
              name: true,
              local_field_id: true,
              local_fields: { select: { name: true } },
            },
          },
        },
      },
    },
  });

  const byUser = new Map<string, MemberClub>();
  for (const assignment of assignments) {
    if (byUser.has(assignment.user_id)) continue;
    const section = assignment.club_sections;
    const club = section?.clubs ?? null;
    byUser.set(assignment.user_id, {
      club_section_id: assignment.club_section_id,
      club_id: club?.club_id ?? null,
      club_name: club?.name ?? null,
      club_type:
        section?.club_type_id !== undefined && section.club_types
          ? { id: section.club_type_id, name: section.club_types.name }
          : null,
      local_field:
        club && club.local_fields
          ? { id: club.local_field_id, name: club.local_fields.name }
          : null,
    });
  }
  return byUser;
}
