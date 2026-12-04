import type { PrismaService } from '../../../../prisma/prisma.service';
import { activePastorDistrictIds } from '../../../../investiture-requests/investiture-pastor-eligibility';
import { AppForbiddenException } from '../../../errors/app.exception';
import { ErrorCode } from '../../../errors/error-codes';
import type { AuthorizationContextService } from '../../../services/authorization-context.service';
import { ActorScope } from '../../actor-scope';
import { GlobalRole } from '../../roles';
import { getRequestValue, getRequiredNumericValue } from '../request-values';
import type { PolicyContext, ResourcePolicy } from '../resource-policy';
import { assertClubAccess } from '../scope/club-access';
import type {
  CoordinatorSectionsCheck,
  InstanceScopeValidator,
} from '../scope/instance-scope';

/**
 * Club-wide scope check. Routes that opted in with `coordinatorSections`
 * (read-only club detail) also admit a coordinator whose canonical scope
 * covers at least one active section of the club. `idParam`, when set, names
 * the route's section param: the coordinator path then needs THAT section,
 * and a club role gets in only through an active assignment in THAT section
 * (territorial actors keep the whole club).
 *
 * When the request gets in only through the coordinator path, the request
 * carries `coordinatorSectionGrant = true` and `coordinatorSectionIds` (the
 * covered sections): handlers narrow what they return to those sections.
 *
 * Routes that opted in with `pastorDistrict` (read-only club detail) also
 * admit, when everything else refuses, a pastor who serves the club's
 * district; the request then carries `pastorDistrictGrant = true`.
 */
export class ClubPolicy implements ResourcePolicy<'club'> {
  readonly type = 'club' as const;

  constructor(
    private readonly authorizationContext: AuthorizationContextService,
    private readonly prisma?: PrismaService,
    private readonly scopes?: InstanceScopeValidator,
  ) {}

  async resolve(context: PolicyContext): Promise<boolean> {
    const { userId, request, resolved, resource } = context;
    const clubId = getRequiredNumericValue(
      getRequestValue(request, 'param', resource.clubIdParam ?? 'clubId'),
      'Club ID not found in request',
    );

    try {
      return await this.resolveClubOrCoordinator(context, clubId);
    } catch (error) {
      if (
        error instanceof AppForbiddenException &&
        resource.pastorDistrict === true &&
        (await this.pastorServesClub(userId, resolved, clubId))
      ) {
        if (request) {
          request.pastorDistrictGrant = true;
        }
        return true;
      }
      throw error;
    }
  }

  private async pastorServesClub(
    userId: string,
    resolved: PolicyContext['resolved'],
    clubId: number,
  ): Promise<boolean> {
    if (!this.prisma || !ActorScope.from(resolved).hasRole(GlobalRole.PASTOR)) {
      return false;
    }
    const districtIds = await activePastorDistrictIds(this.prisma, userId);
    if (districtIds.length === 0) {
      return false;
    }
    const club = await this.prisma.clubs.findFirst({
      where: { club_id: clubId, districlub_type_id: { in: districtIds } },
      select: { club_id: true },
    });
    return club !== null;
  }

  private async resolveClubOrCoordinator(
    { userId, request, resolved, requirement, resource }: PolicyContext,
    clubId: number,
  ): Promise<boolean> {
    const coordinator = this.scopes?.coordinatorSectionsCheck(
      resolved,
      requirement,
      resource,
    );
    const sectionId = resource.idParam
      ? getRequiredNumericValue(
          getRequestValue(request, 'param', resource.idParam),
          'Club section ID not found in request',
        )
      : undefined;

    if (!coordinator) {
      await assertClubAccess(
        this.authorizationContext,
        userId,
        resolved,
        clubId,
        sectionId,
      );
      return true;
    }

    // Same rule as validateInstanceScope: the club branches count only when
    // the requirement is met without the coordinator roles' permissions.
    if (coordinator.clubAuthority) {
      try {
        await assertClubAccess(
          this.authorizationContext,
          userId,
          resolved,
          clubId,
          sectionId,
        );
        return true;
      } catch (error) {
        if (!(error instanceof AppForbiddenException)) throw error;
      }
    }

    // Not a coordinator for this permission: deny without loading sections.
    if (
      !this.scopes?.coordinatorRoleCarries(resolved, coordinator.requirement)
    ) {
      throw new AppForbiddenException(ErrorCode.GUARD_CLUB_SCOPE_REQUIRED);
    }

    const sectionIds = await this.coveredSectionIds(
      userId,
      resolved,
      coordinator,
      clubId,
      sectionId,
    );
    if (sectionIds.length === 0) {
      throw new AppForbiddenException(ErrorCode.GUARD_CLUB_SCOPE_REQUIRED);
    }

    if (request) {
      request.coordinatorSectionGrant = true;
      request.coordinatorSectionIds = sectionIds;
    }
    return true;
  }

  private async coveredSectionIds(
    userId: string,
    resolved: PolicyContext['resolved'],
    coordinator: CoordinatorSectionsCheck,
    clubId: number,
    onlySectionId: number | undefined,
  ): Promise<number[]> {
    if (!this.prisma || !this.scopes) return [];

    const sections = await this.prisma.club_sections.findMany({
      where: {
        main_club_id: clubId,
        active: true,
        ...(onlySectionId !== undefined
          ? { club_section_id: onlySectionId }
          : {}),
      },
      select: { club_section_id: true },
      orderBy: { club_section_id: 'asc' },
    });

    const covered: number[] = [];
    for (const { club_section_id } of sections) {
      if (
        await this.scopes.coordinatorCoversSection(
          userId,
          resolved,
          coordinator.requirement,
          club_section_id,
        )
      ) {
        covered.push(club_section_id);
      }
    }
    return covered;
  }
}
