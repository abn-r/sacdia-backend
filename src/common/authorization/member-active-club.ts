import type { Prisma } from '@prisma/client';

import type { PrismaService } from '../../prisma/prisma.service';

/**
 * Sección de club actual de un miembro, solo para mostrar y filtrar. No
 * concede autoridad.
 */

/** Sección de club actual de un miembro, tal como la ve el revisor. */
export interface MemberClub {
  club_id: number | null;
  club_name: string | null;
  club_section_id: number;
  club_type: { club_type_id: number; name: string } | null;
}

/**
 * Filtro de relación `club_role_assignments` para "el miembro tiene una
 * asignación activa en una sección que cumple `clubSections`".
 */
export function memberActiveClubRelation(
  clubSections: Prisma.club_sectionsWhereInput,
): Prisma.Club_role_assignmentsListRelationFilter {
  return {
    some: {
      active: true,
      status: 'active',
      club_sections: clubSections,
    },
  };
}

/** Miembro con asignación activa en un club cuyo nombre cumple `name`. */
export function memberActiveClubNameRelation(
  name: Prisma.StringFilter,
): Prisma.Club_role_assignmentsListRelationFilter {
  return memberActiveClubRelation({ clubs: { name } });
}

/** Miembro con asignación activa en una sección del tipo de club dado. */
export function memberActiveClubTypeRelation(
  clubTypeId: number,
): Prisma.Club_role_assignmentsListRelationFilter {
  return memberActiveClubRelation({ club_type_id: clubTypeId });
}

/**
 * Sección de club actual de cada miembro, en dos consultas para todos los
 * `userIds`. Misma regla que `HonorsService.resolveUserActiveClubTypeId`:
 * prefiere `users_pr.active_club_assignment_id` si sigue activa y, si no, la
 * asignación activa más reciente (`start_date desc`). Sin asignación: no
 * aparece en el mapa.
 */
export async function resolveMemberClubs(
  prisma: Pick<PrismaService, 'users_pr' | 'club_role_assignments'>,
  userIds: string[],
): Promise<Map<string, MemberClub>> {
  const uniqueUserIds = [...new Set(userIds)];
  if (uniqueUserIds.length === 0) {
    return new Map();
  }

  const [profiles, assignments] = await Promise.all([
    prisma.users_pr.findMany({
      where: { user_id: { in: uniqueUserIds } },
      select: { user_id: true, active_club_assignment_id: true },
    }),
    prisma.club_role_assignments.findMany({
      where: {
        user_id: { in: uniqueUserIds },
        active: true,
        status: 'active',
        club_section_id: { not: null },
      },
      orderBy: { start_date: 'desc' },
      select: {
        assignment_id: true,
        user_id: true,
        club_section_id: true,
        club_sections: {
          select: {
            club_type_id: true,
            club_types: { select: { club_type_id: true, name: true } },
            clubs: { select: { club_id: true, name: true } },
          },
        },
      },
    }),
  ]);

  const explicitByUser = new Map(
    profiles
      .filter((profile) => profile.active_club_assignment_id)
      .map((profile) => [profile.user_id, profile.active_club_assignment_id]),
  );

  const byUser = new Map<string, MemberClub>();
  const pick = (assignment: (typeof assignments)[number]) => {
    if (assignment.club_section_id === null) return;
    byUser.set(assignment.user_id, {
      club_id: assignment.club_sections?.clubs?.club_id ?? null,
      club_name: assignment.club_sections?.clubs?.name ?? null,
      club_section_id: assignment.club_section_id,
      club_type: assignment.club_sections?.club_types
        ? {
            club_type_id: assignment.club_sections.club_types.club_type_id,
            name: assignment.club_sections.club_types.name,
          }
        : null,
    });
  };

  // La explícita gana; el resto ya viene ordenado por la más reciente.
  for (const assignment of assignments) {
    if (explicitByUser.get(assignment.user_id) === assignment.assignment_id) {
      pick(assignment);
    }
  }
  for (const assignment of assignments) {
    if (!byUser.has(assignment.user_id)) pick(assignment);
  }
  return byUser;
}
