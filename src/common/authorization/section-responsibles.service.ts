import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { MemberTerritoryScopeService } from './member-territory-scope.service';
import { ClubRole } from './roles';

/** Names of the people who run a section, `null` when the post is vacant. */
export type SectionResponsibles = {
  director: string | null;
  /** Every current treasurer, one per line. */
  treasurer: string | null;
};

const RESPONSIBLE_ROLES = [
  ClubRole.DIRECTOR,
  ClubRole.TREASURER,
  ClubRole.SECRETARY_TREASURER,
];

/**
 * Read-only: who is the director and the treasurer of each section of a club
 * today. Effectivity comes from `MemberTerritoryScopeService` (the club's Local
 * Field business date), never from an inline predicate. Treasurers are all the
 * active `treasurer`s, else all the active `secretary-treasurer`s.
 */
@Injectable()
export class SectionResponsiblesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly memberScope: MemberTerritoryScopeService,
  ) {}

  async forSections(
    clubId: number,
    sectionIds: number[],
  ): Promise<Map<number, SectionResponsibles>> {
    const result = new Map<number, SectionResponsibles>(
      sectionIds.map((id) => [id, { director: null, treasurer: null }]),
    );
    if (sectionIds.length === 0) return result;

    const club = await this.prisma.clubs.findUnique({
      where: { club_id: clubId },
      select: { local_field_id: true },
    });
    if (club?.local_field_id == null) return result;

    const effective = await this.memberScope.effectiveAssignmentForLocalField(
      club.local_field_id,
    );
    const rows = await this.prisma.club_role_assignments.findMany({
      where: {
        ...effective,
        club_section_id: { in: sectionIds },
        roles: { role_name: { in: RESPONSIBLE_ROLES } },
      },
      select: {
        club_section_id: true,
        roles: { select: { role_name: true } },
        users: { select: { name: true, paternal_last_name: true } },
      },
      orderBy: [{ start_date: 'asc' }, { user_id: 'asc' }],
    });

    const nameOf = (u: {
      name: string | null;
      paternal_last_name: string | null;
    }): string | null =>
      [u.name, u.paternal_last_name].filter(Boolean).join(' ').trim() || null;
    const names = (sectionId: number, role: string): string[] => [
      ...new Set(
        rows
          .filter(
            (row) =>
              row.club_section_id === sectionId && row.roles.role_name === role,
          )
          .map((row) => nameOf(row.users))
          .filter((name): name is string => name !== null),
      ),
    ];

    for (const sectionId of sectionIds) {
      let treasurers = names(sectionId, ClubRole.TREASURER);
      if (treasurers.length === 0) {
        treasurers = names(sectionId, ClubRole.SECRETARY_TREASURER);
      }
      result.set(sectionId, {
        director: names(sectionId, ClubRole.DIRECTOR)[0] ?? null,
        treasurer: treasurers.join('\n') || null,
      });
    }
    return result;
  }
}
