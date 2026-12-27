import type { PrismaService } from '../../prisma/prisma.service';
import { roleHolderAssignmentWhere } from '../../rbac/role-holder-assignment';
import { ClubRole } from './roles';

/** Sections where the user is currently an active member, with their field. */
export function findActiveMemberSections(
  prisma: PrismaService,
  userId: string,
) {
  return prisma.club_role_assignments.findMany({
    where: {
      user_id: userId,
      ...roleHolderAssignmentWhere(),
      status: 'active',
    },
    select: {
      assignment_id: true,
      club_section_id: true,
      club_sections: {
        select: { clubs: { select: { local_field_id: true } } },
      },
    },
  });
}

/** Current service roles (never plain membership) held in the given sections. */
export function findSectionServiceRoles(
  prisma: PrismaService,
  holders: Array<{ user_id: string; club_section_id: number }>,
) {
  return prisma.club_role_assignments.findMany({
    where: {
      ...roleHolderAssignmentWhere(),
      status: 'active',
      roles: { role_name: { not: ClubRole.MEMBER } },
      OR: holders,
    },
    select: {
      user_id: true,
      club_section_id: true,
      roles: { select: { role_name: true } },
    },
  });
}
