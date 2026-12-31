import { Prisma } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import type { MemberTerritoryScopeService } from './member-territory-scope.service';

/**
 * Club-assignment predicates behind the reach of a resource (Recursos V2,
 * «Lo ven {clubs} clubes · {people} personas»). Kept here so access
 * decisions stay in `common/authorization` (access-decision locality
 * ratchet).
 */

/** Scope node of a resource: `system`, `division`, `union` or `local_field`. */
export type ResourceReachNode = { level: string; id: number | null };

type ReachDb = Pick<PrismaService, 'users' | 'local_fields'>;

type ReachMemberTerritory = Pick<
  MemberTerritoryScopeService,
  'effectiveAssignmentForLocalField' | 'effectiveAssignmentForScope'
>;

/** Predicate that matches no club assignment (no local field to date it). */
const MATCH_NO_ASSIGNMENT: Prisma.club_role_assignmentsWhereInput = {
  assignment_id: { in: [] },
};

/**
 * Effective-assignment predicate with the business date of the node's local
 * field (`ClubAssignmentEffectivityPolicy` via `MemberTerritoryScopeService`).
 * Union and division use their lowest-id local field, as the member-centric
 * filters do; system uses the lowest-id local field of the whole system.
 */
async function effectiveAssignmentForResourceNode(
  db: Pick<PrismaService, 'local_fields'>,
  memberTerritory: ReachMemberTerritory,
  node: ResourceReachNode,
): Promise<Prisma.club_role_assignmentsWhereInput> {
  if (node.level === 'local_field' && node.id != null) {
    return memberTerritory.effectiveAssignmentForLocalField(node.id);
  }
  if (node.level === 'union' && node.id != null) {
    return memberTerritory.effectiveAssignmentForScope({
      level: 'union',
      unionId: node.id,
    });
  }
  if (node.level === 'division' && node.id != null) {
    return memberTerritory.effectiveAssignmentForScope({
      level: 'division',
      divisionId: node.id,
    });
  }
  const representative = await db.local_fields.findFirst({
    orderBy: { local_field_id: 'asc' },
    select: { local_field_id: true },
  });
  return representative
    ? memberTerritory.effectiveAssignmentForLocalField(
        representative.local_field_id,
      )
    : MATCH_NO_ASSIGNMENT;
}

/**
 * Counter of the people a resource reaches: distinct active users with an
 * effective club assignment in the given sections. The effective predicate
 * is resolved once per node; the returned function counts per section filter
 * (all sections, or one club type).
 */
export async function resourceReachPeopleCounter(
  db: ReachDb,
  memberTerritory: ReachMemberTerritory,
  node: ResourceReachNode,
): Promise<(sectionsWhere: Prisma.club_sectionsWhereInput) => Promise<number>> {
  const effective = await effectiveAssignmentForResourceNode(
    db,
    memberTerritory,
    node,
  );
  return (sectionsWhere) =>
    db.users.count({
      where: {
        active: true,
        club_role_assignments: {
          some: { ...effective, club_sections: sectionsWhere },
        },
      },
    });
}
