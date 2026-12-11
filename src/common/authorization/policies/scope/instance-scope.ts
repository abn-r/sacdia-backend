import { AppForbiddenException } from '../../../errors/app.exception';
import { ErrorCode } from '../../../errors/error-codes';
import type { PrismaService } from '../../../../prisma/prisma.service';
import type { TemporalContextFactory } from '../../../clock/temporal-context.factory';
import type { AuthorizationResourceMetadata } from '../../../decorators/authorization-resource.decorator';
import type { PermissionRequirement } from '../../../decorators/permissions.decorator';
import type {
  AuthorizationContextService,
  ResolvedAuthorizationProfile,
} from '../../../services/authorization-context.service';
import type { ClubAssignmentEffectivityPolicy } from '../../club-assignment-effectivity.policy';
import { ActorScope } from '../../actor-scope';
import { toTemporalLocalField } from '../../club-assignment-temporal';
import {
  coordinatorRolePermissions,
  coordinatorScopeIncludesSection,
} from '../../coordinator-section-scope';
import {
  getGlobalPermissions,
  hasRequiredPermissions,
} from '../../permission-requirements';

export type AuthorizationSectionType =
  'adventurers' | 'pathfinders' | 'master_guilds';

export type ResolvedInstanceScope = {
  mainClubId: number;
  instanceType: AuthorizationSectionType;
  instanceId: number;
};

/**
 * What a `coordinatorSections` route hands to validateInstanceScope.
 * `clubAuthority`: the requirement is met WITHOUT the coordinator roles'
 * permissions (active club role, direct grants, other global roles). When it
 * is false, the permission came from a coordinator role, and a coordinator's
 * authority is their assignments only: the club branches cannot open the
 * section, the coordinator path decides.
 */
export type CoordinatorSectionsCheck = {
  requirement: PermissionRequirement;
  clubAuthority: boolean;
};

export type ResolvedJointActivityScope = {
  mainClubId: number;
  /** Sections whose active club staff may act on the activity. */
  participatingSectionIds: number[];
  /**
   * Owning section, when known. Only the coordinator path reads it (a
   * coordinator who covers the owner section reads the activity even when
   * the owner has no active instance); club staff keep the rule above.
   */
  ownerSectionId?: number | null;
};

export function buildInstanceScopeFromSection(
  section: {
    club_section_id: number;
    main_club_id: number | null;
    club_type_id: number;
  } | null,
): ResolvedInstanceScope {
  if (!section || !section.main_club_id) {
    throw new AppForbiddenException(ErrorCode.GUARD_CLUB_SCOPE_REQUIRED);
  }

  // Map club_type_id to instance type name for backward compatibility
  const instanceType = clubTypeIdToInstanceType(section.club_type_id);

  return {
    mainClubId: section.main_club_id,
    instanceType,
    instanceId: section.club_section_id,
  };
}

export function clubTypeIdToInstanceType(
  clubTypeId: number,
): AuthorizationSectionType {
  // These mappings follow the club_types catalog convention
  switch (clubTypeId) {
    case 1:
      return 'adventurers';
    case 2:
      return 'pathfinders';
    case 3:
      return 'master_guilds';
    default:
      return 'pathfinders'; // safe fallback
  }
}

export class AssignmentEffectivity {
  constructor(
    private readonly assignmentEffectivity: ClubAssignmentEffectivityPolicy,
    private readonly temporalContexts: TemporalContextFactory,
  ) {}

  /**
   * Vigencia temporal del assignment evaluada con la fecha de negocio de SU
   * Campo Local; toda decision pasa por `ClubAssignmentEffectivityPolicy`.
   */
  isAssignmentEffective(assignment: {
    active: boolean;
    status: string | null;
    start_date: Date;
    end_date: Date | null;
    expires_at: Date | null;
    club_sections?: {
      clubs?: {
        local_fields?: {
          local_field_id: number;
          timezone: string | null;
        } | null;
      } | null;
    } | null;
  }): boolean {
    return this.assignmentEffectivity.isEffective(
      assignment,
      this.temporalContexts.forLocalField(
        toTemporalLocalField(assignment.club_sections?.clubs?.local_fields),
      ),
    );
  }
}

export class InstanceScopeValidator {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorizationContext: AuthorizationContextService,
  ) {}

  /**
   * Only for routes that opted in with `coordinatorSections` (see
   * AuthorizationResourceMetadata); undefined everywhere else, so every other
   * route keeps the generic rule.
   */
  coordinatorSectionsCheck(
    resolved: ResolvedAuthorizationProfile,
    requirement: PermissionRequirement,
    resource: AuthorizationResourceMetadata,
  ): CoordinatorSectionsCheck | undefined {
    if (!resource.coordinatorSections) {
      return undefined;
    }
    return {
      requirement,
      clubAuthority: hasRequiredPermissions(
        resolved,
        requirement,
        resource,
        undefined,
        { excludeCoordinatorRoles: true },
      ),
    };
  }

  /**
   * `coordinator` is set only when the route opted in with
   * `coordinatorSections`. There, the club branches (territory via
   * canManageClub, the active club section) count only when the requirement
   * is met WITHOUT the coordinator roles' permissions: a coordinator's
   * permission is coordinator authority, and only their assignments open a
   * section (a coordinator who is a plain member of the section, or whose
   * territory comes from another role lacking the permission, is not let in
   * by it). A coordinator who is also a director/secretary of the section
   * keeps those club powers: their club role satisfies the requirement alone.
   *
   * When the request gets in ONLY through the coordinator path,
   * `request.coordinatorSectionGrant` is set to true: the caller has
   * coordinator authority over the section, not club authority, so a
   * permission that came from somewhere else (a club role in ANOTHER club
   * that happens to be the active one) must not widen what they see here.
   *
   * `territoryAlsoRequires` (routes that opted in, see
   * AuthorizationResourceMetadata): the territory branch counts only when the
   * actor's global grants also carry those permissions. When territory alone
   * reached the club and no other branch lets the request in, the denial is
   * ACTIVITY_TERRITORY_READ_ONLY instead of GUARD_CLUB_SCOPE_REQUIRED.
   */
  async validateInstanceScope(
    userId: string,
    resolved: ResolvedAuthorizationProfile,
    resourceScope: ResolvedInstanceScope,
    coordinator?: CoordinatorSectionsCheck,
    request?: Record<string, unknown>,
    territoryAlsoRequires?: readonly string[],
  ): Promise<boolean> {
    let territoryDenied = false;
    if (coordinator?.clubAuthority ?? true) {
      const territory = await this.territoryBranch(
        userId,
        resolved,
        resourceScope.mainClubId,
        territoryAlsoRequires,
      );
      if (territory === 'granted') {
        return true;
      }
      territoryDenied = territory === 'read-only';

      const actor = ActorScope.from(resolved);

      if (
        actor.activeClubId === resourceScope.mainClubId &&
        actor.activeSectionId === resourceScope.instanceId
      ) {
        return true;
      }
    }

    if (
      coordinator &&
      (await this.coordinatorCoversSection(
        userId,
        resolved,
        coordinator.requirement,
        resourceScope.instanceId,
      ))
    ) {
      if (request) {
        request.coordinatorSectionGrant = true;
      }
      return true;
    }

    throw new AppForbiddenException(
      territoryDenied
        ? ErrorCode.ACTIVITY_TERRITORY_READ_ONLY
        : ErrorCode.GUARD_CLUB_SCOPE_REQUIRED,
    );
  }

  /**
   * The territory branch (`canManageClub`). With `territoryAlsoRequires`
   * (see AuthorizationResourceMetadata), territory alone is not enough: the
   * actor's global grants must also carry those permissions, else the branch
   * answers 'read-only' and only the club branches can still let them in.
   */
  private async territoryBranch(
    userId: string,
    resolved: ResolvedAuthorizationProfile,
    clubId: number,
    territoryAlsoRequires: readonly string[] | undefined,
  ): Promise<'granted' | 'read-only' | 'none'> {
    if (
      !(await this.authorizationContext.canManageClub(userId, clubId, resolved))
    ) {
      return 'none';
    }
    if (!territoryAlsoRequires || territoryAlsoRequires.length === 0) {
      return 'granted';
    }
    const globalPermissions = getGlobalPermissions(resolved, {
      excludeBaseRole: true,
      excludeCoordinatorRoles: true,
    });
    return territoryAlsoRequires.every((permission) =>
      globalPermissions.has(permission),
    )
      ? 'granted'
      : 'read-only';
  }

  /**
   * A coordinator ROLE carries the requirement by itself (direct grants and
   * club assignments do not count: they say nothing about coordinator
   * territory) and the canonical coordinator scope covers the section.
   */
  async coordinatorCoversSection(
    userId: string,
    resolved: ResolvedAuthorizationProfile,
    requirement: PermissionRequirement,
    clubSectionId: number,
  ): Promise<boolean> {
    if (!this.coordinatorRoleCarries(resolved, requirement)) {
      return false;
    }

    return coordinatorScopeIncludesSection(this.prisma, userId, clubSectionId);
  }

  /** A coordinator ROLE carries the requirement by itself. No DB access. */
  coordinatorRoleCarries(
    resolved: ResolvedAuthorizationProfile,
    requirement: PermissionRequirement,
  ): boolean {
    const coordinatorPermissions = coordinatorRolePermissions(
      resolved.authorization.grants.global_roles,
    );
    return requirement.mode === 'any'
      ? requirement.permissions.some((p) => coordinatorPermissions.has(p))
      : requirement.permissions.every((p) => coordinatorPermissions.has(p));
  }

  async validateAnyInstanceScope(
    userId: string,
    resolved: ResolvedAuthorizationProfile,
    resourceScopes: ResolvedInstanceScope[],
  ): Promise<boolean> {
    if (resourceScopes.length === 0) {
      throw new AppForbiddenException(ErrorCode.GUARD_CLUB_SCOPE_REQUIRED);
    }

    for (const resourceScope of resourceScopes) {
      if (
        await this.authorizationContext.canManageClub(
          userId,
          resourceScope.mainClubId,
          resolved,
        )
      ) {
        return true;
      }
    }

    const actor = ActorScope.from(resolved);

    if (
      resourceScopes.some(
        (resourceScope) =>
          actor.activeClubId === resourceScope.mainClubId &&
          actor.activeSectionId === resourceScope.instanceId,
      )
    ) {
      return true;
    }

    throw new AppForbiddenException(ErrorCode.GUARD_CLUB_SCOPE_REQUIRED);
  }

  /**
   * Authorization check for joint activities.
   * The user is authorized if they have a club-level admin override OR
   * if their active section assignment is ANY of the participating sections.
   * This enables directors of any participating section to manage the joint activity.
   *
   * `coordinator`, `request` and `territoryAlsoRequires` follow
   * validateInstanceScope. A coordinator passes when their canonical scope
   * covers ANY participating section (owner included); the request then
   * carries `coordinatorSectionGrant = true` and `coordinatorSectionIds`
   * (the covered sections).
   */
  async validateJointActivityScope(
    userId: string,
    resolved: ResolvedAuthorizationProfile,
    resourceScope: ResolvedJointActivityScope,
    coordinator?: CoordinatorSectionsCheck,
    request?: Record<string, unknown>,
    territoryAlsoRequires?: readonly string[],
  ): Promise<boolean> {
    let territoryDenied = false;
    if (coordinator?.clubAuthority ?? true) {
      const territory = await this.territoryBranch(
        userId,
        resolved,
        resourceScope.mainClubId,
        territoryAlsoRequires,
      );
      if (territory === 'granted') {
        return true;
      }
      territoryDenied = territory === 'read-only';

      const actor = ActorScope.from(resolved);

      if (
        actor.activeClubId === resourceScope.mainClubId &&
        actor.activeSectionId !== undefined &&
        resourceScope.participatingSectionIds.includes(actor.activeSectionId)
      ) {
        return true;
      }
    }

    if (coordinator) {
      const covered = await this.coveredActivitySections(
        userId,
        resolved,
        coordinator,
        resourceScope,
      );
      if (covered.length > 0) {
        if (request) {
          request.coordinatorSectionGrant = true;
          request.coordinatorSectionIds = covered;
        }
        return true;
      }
    }

    throw new AppForbiddenException(
      territoryDenied
        ? ErrorCode.ACTIVITY_TERRITORY_READ_ONLY
        : ErrorCode.GUARD_CLUB_SCOPE_REQUIRED,
    );
  }

  /**
   * Participating sections (owner first, then the others) that the
   * coordinator's canonical scope covers. Empty, without touching the
   * database, when no coordinator role carries the requirement.
   */
  private async coveredActivitySections(
    userId: string,
    resolved: ResolvedAuthorizationProfile,
    coordinator: CoordinatorSectionsCheck,
    resourceScope: ResolvedJointActivityScope,
  ): Promise<number[]> {
    if (!this.coordinatorRoleCarries(resolved, coordinator.requirement)) {
      return [];
    }
    const candidates = [
      ...new Set([
        ...(resourceScope.ownerSectionId != null
          ? [resourceScope.ownerSectionId]
          : []),
        ...resourceScope.participatingSectionIds,
      ]),
    ];
    const covered: number[] = [];
    for (const sectionId of candidates) {
      if (
        await coordinatorScopeIncludesSection(this.prisma, userId, sectionId)
      ) {
        covered.push(sectionId);
      }
    }
    return covered;
  }
}
