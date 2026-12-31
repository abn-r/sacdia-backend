import { Prisma } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import type { ActorTerritoryScope } from './actor-territory-scope';
import type { MemberTerritoryScopeService } from './member-territory-scope.service';

/**
 * Club-assignment predicates behind admin notifications (Notificaciones V2):
 * who a territory send reaches, which people a viewer may see, and where a
 * person's club lives. Kept here so access decisions stay in
 * `common/authorization` (access-decision locality ratchet).
 */

/** Territories a notification viewer can have once the admin gate passed. */
export type NotificationViewerScope = Extract<
  ActorTerritoryScope,
  { level: 'all' | 'division' | 'union' | 'local_field' }
>;

/** Node a territory send targets (validated against the viewer elsewhere). */
export type NotificationTerritoryNode = {
  level: string;
  id: number | null;
  localFieldId: number | null;
};

type AssignmentDb = Pick<PrismaService, 'club_role_assignments'>;

const SAFE_ALIAS = /^[A-Za-z_][A-Za-z0-9_]*$/;

function assertSafeAlias(alias: string): void {
  if (!SAFE_ALIAS.test(alias)) {
    throw new Error(`Unsafe SQL user alias: ${JSON.stringify(alias)}`);
  }
}

// ---------------------------------------------------------------------------
// Territory sends («Por territorio y rol»)
// ---------------------------------------------------------------------------

/**
 * Effective-assignment predicate for a node, evaluated with the business date
 * of the node's local field (or the union / division representative).
 */
export function effectiveAssignmentForNotificationNode(
  memberTerritory: Pick<
    MemberTerritoryScopeService,
    'effectiveAssignmentForLocalField' | 'effectiveAssignmentForScope'
  >,
  node: NotificationTerritoryNode,
): Promise<Prisma.club_role_assignmentsWhereInput> {
  if (typeof node.localFieldId === 'number') {
    return memberTerritory.effectiveAssignmentForLocalField(node.localFieldId);
  }
  const scope: ActorTerritoryScope =
    node.level === 'union'
      ? { level: 'union', unionId: node.id as number }
      : { level: 'division', divisionId: node.id as number };
  return memberTerritory.effectiveAssignmentForScope(scope);
}

/**
 * Effective assignments of active people with a membership role in the
 * node's sections. One row per assignment; callers dedupe by `user_id`.
 */
export function findTerritoryAudienceAssignments(
  db: AssignmentDb,
  effective: Prisma.club_role_assignmentsWhereInput,
  sectionsWhere: Prisma.club_sectionsWhereInput,
  roleNames: readonly string[],
): Promise<Array<{ user_id: string; roles: { role_name: string } | null }>> {
  return db.club_role_assignments.findMany({
    where: {
      ...effective,
      club_sections: sectionsWhere,
      users: { active: true },
      roles: { role_name: { in: [...roleNames] } },
    },
    select: { user_id: true, roles: { select: { role_name: true } } },
  });
}

// ---------------------------------------------------------------------------
// People search and display (a person's current club)
// ---------------------------------------------------------------------------

/** People with a live club assignment in a club whose name contains `term`. */
export function usersInClubNamedWhere(term: string): Prisma.usersWhereInput {
  return {
    club_role_assignments: {
      some: {
        active: true,
        status: 'active',
        club_sections: {
          clubs: { name: { contains: term, mode: 'insensitive' } },
        },
      },
    },
  };
}

export type PersonFirstClub = {
  clubName: string | null;
  clubTypeName: string | null;
  localFieldId: number | null;
};

/**
 * First live club assignment (lowest section id) of each person, for display
 * and for a person's home territory. Not an access gate.
 */
export async function firstLiveClubByUser(
  db: AssignmentDb,
  userIds: readonly string[],
): Promise<Map<string, PersonFirstClub>> {
  const result = new Map<string, PersonFirstClub>();
  if (userIds.length === 0) return result;
  const rows = await db.club_role_assignments.findMany({
    where: {
      user_id: { in: [...new Set(userIds)] },
      active: true,
      status: 'active',
      club_section_id: { not: null },
    },
    orderBy: [{ user_id: 'asc' }, { club_section_id: 'asc' }],
    select: {
      user_id: true,
      club_sections: {
        select: {
          club_types: { select: { name: true } },
          clubs: { select: { name: true, local_field_id: true } },
        },
      },
    },
  });
  for (const row of rows) {
    if (result.has(row.user_id)) continue;
    result.set(row.user_id, {
      clubName: row.club_sections?.clubs?.name ?? null,
      clubTypeName: row.club_sections?.club_types?.name ?? null,
      localFieldId: row.club_sections?.clubs?.local_field_id ?? null,
    });
  }
  return result;
}

// ---------------------------------------------------------------------------
// Raw SQL (history reads)
// ---------------------------------------------------------------------------

/**
 * Raw-SQL twin of `memberInLocalFieldWhere | memberInUnionWhere |
 * memberInDivisionWhere` (actor-territory-scope.ts): a person belongs to the
 * territory by their own `users` row OR by an EFFECTIVE club assignment in a
 * club of that territory. `effectiveSql` is the effectivity predicate over the
 * alias `cra` (`ClubAssignmentEffectivityPolicy.toSql(context, 'cra')`); null
 * means the club path cannot be evaluated and adds nobody (fail closed).
 * `all` → `TRUE`.
 */
export function scopedUsersSql(
  scope: NotificationViewerScope,
  effectiveSql: Prisma.Sql | null,
  userAlias = 'u',
): Prisma.Sql {
  assertSafeAlias(userAlias);
  if (scope.level === 'all') return Prisma.sql`TRUE`;

  const u = (column: string) => Prisma.raw(`${userAlias}.${column}`);
  const viaClub = (clubPredicate: Prisma.Sql) =>
    effectiveSql
      ? Prisma.sql`EXISTS (
          SELECT 1 FROM club_role_assignments cra
          JOIN club_sections cs ON cs.club_section_id = cra.club_section_id
          JOIN clubs c ON c.club_id = cs.main_club_id
          JOIN local_fields lf ON lf.local_field_id = c.local_field_id
          JOIN unions un ON un.union_id = lf.union_id
          WHERE cra.user_id = ${u('user_id')} AND ${effectiveSql} AND ${clubPredicate})`
      : Prisma.sql`FALSE`;

  switch (scope.level) {
    case 'local_field':
      return Prisma.sql`(${u('local_field_id')} = ${scope.localFieldId}
        OR ${viaClub(Prisma.sql`c.local_field_id = ${scope.localFieldId}`)})`;
    case 'union':
      return Prisma.sql`(${u('union_id')} = ${scope.unionId}
        OR EXISTS (SELECT 1 FROM local_fields hlf
                   WHERE hlf.local_field_id = ${u('local_field_id')} AND hlf.union_id = ${scope.unionId})
        OR ${viaClub(Prisma.sql`lf.union_id = ${scope.unionId}`)})`;
    case 'division':
      return Prisma.sql`(EXISTS (SELECT 1 FROM unions hu
                   WHERE hu.union_id = ${u('union_id')} AND hu.division_id = ${scope.divisionId})
        OR EXISTS (SELECT 1 FROM local_fields hlf JOIN unions hu ON hu.union_id = hlf.union_id
                   WHERE hlf.local_field_id = ${u('local_field_id')} AND hu.division_id = ${scope.divisionId})
        OR ${viaClub(Prisma.sql`un.division_id = ${scope.divisionId}`)})`;
  }
}

/**
 * Child key of a person below a local field (its club) or a club (its
 * section), through their effective assignments: the lowest matching id, or
 * NULL when none. `effectiveSql` is over the alias `cra`; null → NULL key.
 */
export function effectiveChildKeySql(
  parent: 'local_field' | 'club',
  parentId: number,
  effectiveSql: Prisma.Sql | null,
  userAlias = 'u',
): Prisma.Sql {
  assertSafeAlias(userAlias);
  if (!effectiveSql) return Prisma.sql`NULL::int`;
  const userId = Prisma.raw(`${userAlias}.user_id`);
  return parent === 'local_field'
    ? Prisma.sql`(SELECT MIN(c.club_id) FROM club_role_assignments cra
        JOIN club_sections cs ON cs.club_section_id = cra.club_section_id
        JOIN clubs c ON c.club_id = cs.main_club_id
        WHERE cra.user_id = ${userId} AND ${effectiveSql} AND c.local_field_id = ${parentId})`
    : Prisma.sql`(SELECT MIN(cs.club_section_id) FROM club_role_assignments cra
        JOIN club_sections cs ON cs.club_section_id = cra.club_section_id
        WHERE cra.user_id = ${userId} AND ${effectiveSql} AND cs.main_club_id = ${parentId})`;
}
