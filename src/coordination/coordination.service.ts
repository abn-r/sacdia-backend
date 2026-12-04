import { Injectable } from '@nestjs/common';
import { Prisma, coordinator_assignment_type } from '@prisma/client';
import {
  AppBadRequestException,
  AppConflictException,
  AppForbiddenException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import {
  clubsWhereForActor,
  hasTerritorialRecorte,
  LOCAL_FIELD_ROLES,
  resolveActorTerritoryScope,
  toTerritoryId,
  type ActorTerritoryScope,
} from '../common/authorization/actor-territory-scope';
import {
  activeCoordinatorAssignmentWhere,
  resolveCoordinatorAssignmentSectionIds,
  startOfUtcDay,
} from '../common/authorization/coordinator-section-scope';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import { InstitutionalHierarchyService } from '../common/services/institutional-hierarchy.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateCoordinationZoneDto,
  CreateCoordinatorAssignmentDto,
  UpdateCoordinationZoneDto,
  UpdateCoordinatorAssignmentDto,
} from './dto';
import { GlobalRole } from '../common/authorization/roles';
import { ADMIN_SCOPE_ROLES } from '../common/authorization/role-sets';

const COORDINATOR_ROLE_NAMES = [
  GlobalRole.COORDINATOR,
  GlobalRole.ZONE_COORDINATOR,
  GlobalRole.GENERAL_COORDINATOR,
];

const DIRECTOR_ROLE_NAME = 'director';

const COORDINATOR_ROLE_RANK: Record<string, number> = {
  [GlobalRole.GENERAL_COORDINATOR]: 0,
  coordinator: 1,
  [GlobalRole.ZONE_COORDINATOR]: 2,
};

export type CoordinatorBackfillSkipReason =
  | 'already_has_general'
  | 'already_assigned'
  | 'director_conflict'
  | 'general_slot_taken';

export type CoordinatorBackfillCandidate = {
  user_id: string;
  email: string | null;
  name: string | null;
  paternal_last_name: string | null;
  maternal_last_name: string | null;
  role_name: string;
};

export type CoordinatorBackfillResult = {
  dry_run: boolean;
  local_field_id: number;
  existing_general: {
    assignment_id: string;
    user_id: string;
  } | null;
  created: Array<
    CoordinatorBackfillCandidate & {
      assignment_id: string | null;
    }
  >;
  skipped: Array<
    CoordinatorBackfillCandidate & {
      reason: CoordinatorBackfillSkipReason;
    }
  >;
};

type SectionScopeRow = {
  club_section_id: number;
  name: string | null;
  club_type_id: number;
  club_type_name: string | null;
  club_id: number | null;
  club_name: string | null;
  district_id: number | null;
  district_name: string | null;
  local_field_id: number | null;
  local_field_name: string | null;
};

@Injectable()
export class CoordinationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorizationContext: AuthorizationContextService,
    private readonly hierarchy: InstitutionalHierarchyService,
  ) {}

  async listZones(actorUserId: string, localFieldId: number) {
    await this.ensureActorCanReachLocalField(actorUserId, localFieldId);

    return this.prisma.coordination_zones.findMany({
      where: { local_field_id: localFieldId },
      orderBy: [{ active: 'desc' }, { name: 'asc' }],
      include: {
        districts: {
          orderBy: [{ active: 'desc' }, { created_at: 'asc' }],
          include: {
            districts: {
              select: {
                districlub_type_id: true,
                name: true,
                active: true,
                local_field_id: true,
              },
            },
          },
        },
      },
    });
  }

  async createZone(
    actorUserId: string,
    localFieldId: number,
    dto: CreateCoordinationZoneDto,
  ) {
    await this.ensureActorCanEditLocalField(actorUserId, localFieldId);
    await this.assertLocalFieldExists(localFieldId);

    try {
      return await this.prisma.coordination_zones.create({
        data: {
          local_field_id: localFieldId,
          name: dto.name.trim(),
          description: dto.description?.trim() || null,
          active: dto.active ?? true,
        },
      });
    } catch (error) {
      this.rethrowPrismaConflict(error);
      throw error;
    }
  }

  async updateZone(
    actorUserId: string,
    zoneId: number,
    dto: UpdateCoordinationZoneDto,
  ) {
    const zone = await this.getZoneOrThrow(zoneId);
    await this.ensureActorCanEditLocalField(actorUserId, zone.local_field_id);

    try {
      return await this.prisma.coordination_zones.update({
        where: { zone_id: zoneId },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.description !== undefined
            ? { description: dto.description?.trim() || null }
            : {}),
          ...(dto.active !== undefined ? { active: dto.active } : {}),
        },
      });
    } catch (error) {
      this.rethrowPrismaConflict(error);
      throw error;
    }
  }

  async assignDistrictToZone(
    actorUserId: string,
    zoneId: number,
    districtId: number,
  ) {
    const zone = await this.getZoneOrThrow(zoneId);
    await this.ensureActorCanEditLocalField(actorUserId, zone.local_field_id);

    const district = await this.prisma.districts.findUnique({
      where: { districlub_type_id: districtId },
      select: { districlub_type_id: true, local_field_id: true },
    });

    if (!district) {
      throw new AppNotFoundException(ErrorCode.ADMIN_DISTRICT_NOT_FOUND);
    }

    if (district.local_field_id !== zone.local_field_id) {
      throw new AppBadRequestException(ErrorCode.RECORD_CONFLICT, {
        reason: 'district_local_field_mismatch',
      });
    }

    const activeMembership =
      await this.prisma.coordination_zone_districts.findFirst({
        where: {
          districlub_type_id: districtId,
          active: true,
          zone_id: { not: zoneId },
        },
      });

    if (activeMembership) {
      throw new AppConflictException(ErrorCode.RECORD_CONFLICT, {
        reason: 'district_already_in_active_zone',
      });
    }

    const existing = await this.prisma.coordination_zone_districts.findFirst({
      where: { zone_id: zoneId, districlub_type_id: districtId },
    });

    if (existing) {
      return this.prisma.coordination_zone_districts.update({
        where: { zone_district_id: existing.zone_district_id },
        data: { active: true },
      });
    }

    return this.prisma.coordination_zone_districts.create({
      data: {
        zone_id: zoneId,
        districlub_type_id: districtId,
        active: true,
      },
    });
  }

  async removeDistrictFromZone(
    actorUserId: string,
    zoneId: number,
    districtId: number,
  ) {
    const zone = await this.getZoneOrThrow(zoneId);
    await this.ensureActorCanEditLocalField(actorUserId, zone.local_field_id);

    const membership = await this.prisma.coordination_zone_districts.findFirst({
      where: { zone_id: zoneId, districlub_type_id: districtId, active: true },
    });

    if (!membership) {
      throw new AppNotFoundException(ErrorCode.RECORD_NOT_FOUND);
    }

    return this.prisma.coordination_zone_districts.update({
      where: { zone_district_id: membership.zone_district_id },
      data: { active: false },
    });
  }

  async listAssignments(
    actorUserId: string,
    localFieldId: number,
    active?: boolean,
  ) {
    await this.ensureActorCanReachLocalField(actorUserId, localFieldId);

    return this.prisma.coordinator_assignments.findMany({
      where: {
        local_field_id: localFieldId,
        ...(active === undefined ? {} : { active }),
      },
      orderBy: [{ active: 'desc' }, { created_at: 'desc' }],
      include: {
        users: {
          select: {
            user_id: true,
            email: true,
            name: true,
            paternal_last_name: true,
            maternal_last_name: true,
          },
        },
        coordination_zones: {
          select: { zone_id: true, name: true, active: true },
        },
        club_types: {
          select: { club_type_id: true, name: true, active: true },
        },
        club_sections: {
          select: {
            club_section_id: true,
            active: true,
            club_type_id: true,
            clubs: { select: { club_id: true, name: true } },
            club_types: { select: { club_type_id: true, name: true } },
          },
        },
      },
    });
  }

  async createAssignment(
    actorUserId: string,
    localFieldId: number,
    dto: CreateCoordinatorAssignmentDto,
  ) {
    await this.ensureActorCanEditLocalField(actorUserId, localFieldId);
    await this.assertLocalFieldExists(localFieldId);
    this.assertAssignmentShape(dto);
    this.assertValidDateRange(dto.start_date, dto.end_date);
    await this.assertUserCanReceiveCoordinatorAssignment(dto.user_id);
    await this.assertAssignmentReferencesMatchLocalField(localFieldId, dto);

    const sectionIds = await this.resolveSectionIdsForAssignmentInput(
      localFieldId,
      dto.assignment_type,
      dto.zone_id,
      dto.club_type_id,
      dto.club_section_id,
    );
    await this.assertNoDirectorConflict(dto.user_id, sectionIds);

    try {
      return await this.prisma.coordinator_assignments.create({
        data: {
          user_id: dto.user_id,
          local_field_id: localFieldId,
          assignment_type: dto.assignment_type,
          zone_id: dto.zone_id ?? null,
          club_type_id: dto.club_type_id ?? null,
          club_section_id: dto.club_section_id ?? null,
          active: dto.active ?? true,
          start_date: dto.start_date ? new Date(dto.start_date) : undefined,
          end_date: dto.end_date ? new Date(dto.end_date) : null,
          created_by: actorUserId,
        },
      });
    } catch (error) {
      this.rethrowPrismaConflict(error);
      throw error;
    }
  }

  async updateAssignment(
    actorUserId: string,
    assignmentId: string,
    dto: UpdateCoordinatorAssignmentDto,
  ) {
    const current = await this.prisma.coordinator_assignments.findUnique({
      where: { assignment_id: assignmentId },
    });

    if (!current) {
      throw new AppNotFoundException(ErrorCode.RECORD_NOT_FOUND);
    }

    await this.ensureActorCanEditLocalField(
      actorUserId,
      current.local_field_id,
    );

    const next = {
      user_id: dto.user_id ?? current.user_id,
      assignment_type: dto.assignment_type ?? current.assignment_type,
      zone_id: dto.zone_id ?? current.zone_id ?? undefined,
      club_type_id: dto.club_type_id ?? current.club_type_id ?? undefined,
      club_section_id:
        dto.club_section_id ?? current.club_section_id ?? undefined,
      start_date:
        dto.start_date ?? current.start_date?.toISOString().slice(0, 10),
      end_date: dto.end_date ?? current.end_date?.toISOString().slice(0, 10),
    } satisfies CreateCoordinatorAssignmentDto;

    this.assertAssignmentShape(next);
    this.assertValidDateRange(next.start_date, next.end_date);
    await this.assertUserCanReceiveCoordinatorAssignment(next.user_id);
    await this.assertAssignmentReferencesMatchLocalField(
      current.local_field_id,
      next,
    );

    if (dto.active === true || current.active) {
      const sectionIds = await this.resolveSectionIdsForAssignmentInput(
        current.local_field_id,
        next.assignment_type,
        next.zone_id,
        next.club_type_id,
        next.club_section_id,
      );
      await this.assertNoDirectorConflict(next.user_id, sectionIds);
    }

    try {
      return await this.prisma.coordinator_assignments.update({
        where: { assignment_id: assignmentId },
        data: {
          ...(dto.user_id !== undefined ? { user_id: dto.user_id } : {}),
          ...(dto.assignment_type !== undefined
            ? { assignment_type: dto.assignment_type }
            : {}),
          ...(dto.zone_id !== undefined ? { zone_id: dto.zone_id } : {}),
          ...(dto.club_type_id !== undefined
            ? { club_type_id: dto.club_type_id }
            : {}),
          ...(dto.club_section_id !== undefined
            ? { club_section_id: dto.club_section_id }
            : {}),
          ...(dto.active !== undefined ? { active: dto.active } : {}),
          ...(dto.start_date !== undefined
            ? { start_date: new Date(dto.start_date) }
            : {}),
          ...(dto.end_date !== undefined
            ? { end_date: dto.end_date ? new Date(dto.end_date) : null }
            : {}),
        },
      });
    } catch (error) {
      this.rethrowPrismaConflict(error);
      throw error;
    }
  }

  async resolveCoordinatorScope(userId: string) {
    const assignments = await this.prisma.coordinator_assignments.findMany({
      where: {
        user_id: userId,
        ...this.activeAssignmentWindowWhere(),
      },
      orderBy: [{ assignment_type: 'asc' }, { created_at: 'asc' }],
    });

    const sectionIds = new Set<number>();

    for (const assignment of assignments) {
      const ids = await this.resolveSectionIdsForAssignmentInput(
        assignment.local_field_id,
        assignment.assignment_type,
        assignment.zone_id ?? undefined,
        assignment.club_type_id ?? undefined,
        assignment.club_section_id ?? undefined,
      );
      ids.forEach((id) => sectionIds.add(id));
    }

    const sections = await this.findSectionScopeRows([...sectionIds]);

    return {
      is_coordinator: assignments.length > 0 && sections.length > 0,
      club_section_ids: sections.map((section) => section.club_section_id),
      assignments: assignments.map((assignment) => ({
        assignment_id: assignment.assignment_id,
        assignment_type: assignment.assignment_type,
        local_field_id: assignment.local_field_id,
        zone_id: assignment.zone_id,
        club_type_id: assignment.club_type_id,
        club_section_id: assignment.club_section_id,
      })),
      sections,
    };
  }

  async getEffectiveCoordinatorSectionIds(userId: string): Promise<number[]> {
    const scope = await this.resolveCoordinatorScope(userId);
    return scope.club_section_ids;
  }

  async getSectionIdsForLocalField(localFieldId: number): Promise<number[]> {
    const sections = await this.prisma.club_sections.findMany({
      where: {
        active: true,
        clubs: { is: { active: true, local_field_id: localFieldId } },
      },
      select: { club_section_id: true },
    });
    return sections.map((section) => section.club_section_id);
  }

  async getSectionIdsForTerritory(
    territory: ActorTerritoryScope,
  ): Promise<number[]> {
    const sections = await this.prisma.club_sections.findMany({
      where: {
        active: true,
        clubs: { is: { active: true, ...clubsWhereForActor(territory) } },
      },
      select: { club_section_id: true },
    });
    return sections.map((section) => section.club_section_id);
  }

  /**
   * Super-admin → no filter (undefined). Admin / assistant-admin → sections
   * of their anchor territory (403 without one). Local-field directors → sections of their
   * campo. Coordinators → assigned sections. Anyone else → 403.
   */
  async resolveCoordinatorLikeSectionScope(
    actorId: string,
  ): Promise<number[] | undefined> {
    const resolved =
      await this.authorizationContext.resolveUserAuthorization(actorId);
    const roleNames = new Set(
      resolved.authorization.grants.global_roles.map((grant) =>
        grant.role_name.toLowerCase(),
      ),
    );

    if (roleNames.has(GlobalRole.SUPER_ADMIN)) {
      return undefined;
    }

    // Admin / assistant-admin are territorial: sections of the clubs inside
    // their anchor (union, local field or division). No anchor, no reach.
    if (
      roleNames.has(GlobalRole.ADMIN) ||
      roleNames.has(GlobalRole.ASSISTANT_ADMIN)
    ) {
      const territory = resolveActorTerritoryScope(resolved);
      if (!hasTerritorialRecorte(territory)) {
        throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
      }
      return this.getSectionIdsForTerritory(territory);
    }

    if ([...LOCAL_FIELD_ROLES].some((role) => roleNames.has(role))) {
      const actorFieldId = toTerritoryId(
        resolved.authorization.effective.scope.global.local_field?.id,
      );
      if (actorFieldId === undefined) {
        throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
      }
      return this.getSectionIdsForLocalField(actorFieldId);
    }

    const isCoordinator =
      roleNames.has(GlobalRole.COORDINATOR) ||
      roleNames.has(GlobalRole.ZONE_COORDINATOR) ||
      roleNames.has(GlobalRole.GENERAL_COORDINATOR);

    if (!isCoordinator) {
      throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
    }

    return this.getEffectiveCoordinatorSectionIds(actorId);
  }

  async backfillLegacyAssignments(
    actorUserId: string,
    localFieldId: number,
    dryRun = true,
  ): Promise<CoordinatorBackfillResult> {
    await this.ensureActorCanEditLocalField(actorUserId, localFieldId);
    await this.assertLocalFieldExists(localFieldId);

    const existingGeneral = await this.prisma.coordinator_assignments.findFirst(
      {
        where: {
          local_field_id: localFieldId,
          assignment_type: coordinator_assignment_type.GENERAL,
          ...this.activeAssignmentWindowWhere(),
        },
        select: { assignment_id: true, user_id: true },
      },
    );

    const candidates = await this.prisma.users.findMany({
      where: {
        local_field_id: localFieldId,
        active: true,
        users_roles: {
          some: {
            active: true,
            roles: {
              active: true,
              role_name: { in: COORDINATOR_ROLE_NAMES },
            },
          },
        },
      },
      select: {
        user_id: true,
        email: true,
        name: true,
        paternal_last_name: true,
        maternal_last_name: true,
        created_at: true,
        users_roles: {
          where: {
            active: true,
            roles: {
              active: true,
              role_name: { in: COORDINATOR_ROLE_NAMES },
            },
          },
          select: { roles: { select: { role_name: true } } },
        },
      },
    });

    const ranked = [...candidates].sort((left, right) => {
      const rankDelta =
        this.bestCoordinatorRoleRank(left.users_roles) -
        this.bestCoordinatorRoleRank(right.users_roles);
      if (rankDelta !== 0) return rankDelta;
      return left.created_at.getTime() - right.created_at.getTime();
    });

    const created: CoordinatorBackfillResult['created'] = [];
    const skipped: CoordinatorBackfillResult['skipped'] = [];
    let generalTaken = Boolean(existingGeneral);

    const sectionIds = await this.resolveSectionIdsForAssignmentInput(
      localFieldId,
      coordinator_assignment_type.GENERAL,
    );

    for (const candidate of ranked) {
      const summary = this.toBackfillCandidate(candidate);

      if (existingGeneral?.user_id === candidate.user_id) {
        skipped.push({ ...summary, reason: 'already_has_general' });
        continue;
      }

      const existingAssignment =
        await this.prisma.coordinator_assignments.findFirst({
          where: {
            user_id: candidate.user_id,
            local_field_id: localFieldId,
            ...this.activeAssignmentWindowWhere(),
          },
          select: { assignment_id: true },
        });

      if (existingAssignment) {
        skipped.push({ ...summary, reason: 'already_assigned' });
        continue;
      }

      const conflictSectionId = await this.findDirectorConflictSectionId(
        candidate.user_id,
        sectionIds,
      );
      if (conflictSectionId) {
        skipped.push({ ...summary, reason: 'director_conflict' });
        continue;
      }

      if (generalTaken) {
        skipped.push({ ...summary, reason: 'general_slot_taken' });
        continue;
      }

      if (dryRun) {
        created.push({ ...summary, assignment_id: null });
        generalTaken = true;
        continue;
      }

      const assignment = await this.createAssignment(
        actorUserId,
        localFieldId,
        {
          user_id: candidate.user_id,
          assignment_type: coordinator_assignment_type.GENERAL,
        },
      );
      created.push({ ...summary, assignment_id: assignment.assignment_id });
      generalTaken = true;
    }

    return {
      dry_run: dryRun,
      local_field_id: localFieldId,
      existing_general: existingGeneral,
      created,
      skipped,
    };
  }

  private bestCoordinatorRoleRank(
    roles: Array<{ roles: { role_name: string } | null }>,
  ): number {
    const ranks = roles.map(
      (entry) => COORDINATOR_ROLE_RANK[entry.roles?.role_name ?? ''] ?? 99,
    );
    return ranks.length > 0 ? Math.min(...ranks) : 99;
  }

  private toBackfillCandidate(user: {
    user_id: string;
    email: string | null;
    name: string | null;
    paternal_last_name: string | null;
    maternal_last_name: string | null;
    users_roles: Array<{ roles: { role_name: string } | null }>;
  }): CoordinatorBackfillCandidate {
    const rankedNames = [...user.users_roles]
      .map((entry) => entry.roles?.role_name)
      .filter((name): name is string => Boolean(name))
      .sort(
        (left, right) =>
          (COORDINATOR_ROLE_RANK[left] ?? 99) -
          (COORDINATOR_ROLE_RANK[right] ?? 99),
      );

    return {
      user_id: user.user_id,
      email: user.email,
      name: user.name,
      paternal_last_name: user.paternal_last_name,
      maternal_last_name: user.maternal_last_name,
      role_name: rankedNames[0] ?? 'coordinator',
    };
  }

  /**
   * Writes (zones, districts, assignments, backfill) are the local field's job:
   * admin scope (admin, assistant-admin, super-admin) or director/assistant of
   * the field. Union and division roles only read, even when their territory
   * covers the field. The role check runs before the hierarchy check.
   */
  private async ensureActorCanEditLocalField(
    actorUserId: string,
    localFieldId: number,
  ): Promise<void> {
    const resolved =
      await this.authorizationContext.resolveUserAuthorization(actorUserId);
    const roleNames = new Set(
      (resolved.authorization?.grants?.global_roles ?? []).map((grant) =>
        grant.role_name.trim().toLowerCase(),
      ),
    );
    const canWrite =
      ADMIN_SCOPE_ROLES.some((role) => roleNames.has(role)) ||
      [...LOCAL_FIELD_ROLES].some((role) => roleNames.has(role));
    if (!canWrite) {
      throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
    }
    await this.ensureActorCanReachLocalField(actorUserId, localFieldId);
  }

  /** Territorial check shared by reads (union and division included) and writes. */
  private async ensureActorCanReachLocalField(
    actorUserId: string,
    localFieldId: number,
  ): Promise<void> {
    const resolved =
      await this.authorizationContext.resolveUserAuthorization(actorUserId);
    const scope = await this.hierarchy.resolveCurrent({ localFieldId });

    if (
      !this.authorizationContext.canAccessHierarchyScope(
        resolved,
        scope,
        'current-write',
      )
    ) {
      throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
    }
  }

  private async assertLocalFieldExists(localFieldId: number): Promise<void> {
    const exists = await this.prisma.local_fields.findUnique({
      where: { local_field_id: localFieldId },
      select: { local_field_id: true },
    });

    if (!exists) {
      throw new AppNotFoundException(ErrorCode.ADMIN_LOCAL_FIELD_NOT_FOUND);
    }
  }

  private async getZoneOrThrow(zoneId: number) {
    const zone = await this.prisma.coordination_zones.findUnique({
      where: { zone_id: zoneId },
    });

    if (!zone) {
      throw new AppNotFoundException(ErrorCode.RECORD_NOT_FOUND);
    }

    return zone;
  }

  private assertAssignmentShape(dto: {
    assignment_type: coordinator_assignment_type;
    zone_id?: number | null;
    club_type_id?: number | null;
    club_section_id?: number | null;
  }): void {
    const hasZone = dto.zone_id !== undefined && dto.zone_id !== null;
    const hasClubType =
      dto.club_type_id !== undefined && dto.club_type_id !== null;
    const hasClubSection =
      dto.club_section_id !== undefined && dto.club_section_id !== null;

    if (
      dto.assignment_type === coordinator_assignment_type.GENERAL &&
      !hasZone &&
      !hasClubType &&
      !hasClubSection
    ) {
      return;
    }

    if (
      dto.assignment_type === coordinator_assignment_type.ZONE &&
      hasZone &&
      hasClubType &&
      !hasClubSection
    ) {
      return;
    }

    if (
      dto.assignment_type === coordinator_assignment_type.SECTION &&
      !hasZone &&
      !hasClubType &&
      hasClubSection
    ) {
      return;
    }

    throw new AppBadRequestException(ErrorCode.RECORD_CONFLICT, {
      reason: 'invalid_coordinator_assignment_shape',
    });
  }

  private assertValidDateRange(startDate?: string, endDate?: string): void {
    if (!startDate || !endDate) return;

    if (new Date(endDate).getTime() < new Date(startDate).getTime()) {
      throw new AppBadRequestException(ErrorCode.RECORD_CONFLICT, {
        reason: 'invalid_date_range',
      });
    }
  }

  private async assertUserCanReceiveCoordinatorAssignment(
    userId: string,
  ): Promise<void> {
    const user = await this.prisma.users.findUnique({
      where: { user_id: userId },
      select: {
        user_id: true,
        users_roles: {
          where: {
            active: true,
            roles: {
              active: true,
              role_name: { in: COORDINATOR_ROLE_NAMES },
            },
          },
          select: { role_id: true },
        },
      },
    });

    if (!user) {
      throw new AppNotFoundException(ErrorCode.RBAC_USER_NOT_FOUND);
    }

    if (user.users_roles.length === 0) {
      throw new AppBadRequestException(ErrorCode.RECORD_CONFLICT, {
        reason: 'user_missing_coordinator_role',
      });
    }
  }

  private async assertAssignmentReferencesMatchLocalField(
    localFieldId: number,
    dto: {
      assignment_type: coordinator_assignment_type;
      zone_id?: number | null;
      club_type_id?: number | null;
      club_section_id?: number | null;
    },
  ): Promise<void> {
    if (dto.assignment_type === coordinator_assignment_type.GENERAL) return;

    if (dto.assignment_type === coordinator_assignment_type.ZONE) {
      const zone = await this.prisma.coordination_zones.findUnique({
        where: { zone_id: dto.zone_id ?? 0 },
        select: { local_field_id: true },
      });

      if (!zone) {
        throw new AppNotFoundException(ErrorCode.RECORD_NOT_FOUND);
      }

      if (zone.local_field_id !== localFieldId) {
        throw new AppBadRequestException(ErrorCode.RECORD_CONFLICT, {
          reason: 'zone_local_field_mismatch',
        });
      }

      const clubType = await this.prisma.club_types.findUnique({
        where: { club_type_id: dto.club_type_id ?? 0 },
        select: { club_type_id: true },
      });

      if (!clubType) {
        throw new AppNotFoundException(ErrorCode.ADMIN_CLUB_TYPE_NOT_FOUND);
      }

      return;
    }

    const section = await this.prisma.club_sections.findUnique({
      where: { club_section_id: dto.club_section_id ?? 0 },
      select: {
        club_section_id: true,
        clubs: { select: { local_field_id: true } },
      },
    });

    if (!section) {
      throw new AppNotFoundException(ErrorCode.CLUB_SECTION_NOT_FOUND);
    }

    if (section.clubs?.local_field_id !== localFieldId) {
      throw new AppBadRequestException(ErrorCode.RECORD_CONFLICT, {
        reason: 'section_local_field_mismatch',
      });
    }
  }

  private async resolveSectionIdsForAssignmentInput(
    localFieldId: number,
    assignmentType: coordinator_assignment_type,
    zoneId?: number | null,
    clubTypeId?: number | null,
    clubSectionId?: number | null,
  ): Promise<number[]> {
    return resolveCoordinatorAssignmentSectionIds(this.prisma, {
      localFieldId,
      assignmentType,
      zoneId,
      clubTypeId,
      clubSectionId,
    });
  }

  private async findDirectorConflictSectionId(
    userId: string,
    clubSectionIds: number[],
  ): Promise<number | null> {
    if (clubSectionIds.length === 0) return null;

    const activeDirectorAssignment =
      await this.prisma.club_role_assignments.findFirst({
        where: {
          user_id: userId,
          active: true,
          status: 'active',
          club_section_id: { in: clubSectionIds },
          start_date: { lte: this.today() },
          OR: [{ end_date: null }, { end_date: { gte: this.today() } }],
          roles: {
            role_name: DIRECTOR_ROLE_NAME,
            active: true,
          },
        },
        select: { club_section_id: true },
      });

    return activeDirectorAssignment?.club_section_id ?? null;
  }

  private async assertNoDirectorConflict(
    userId: string,
    clubSectionIds: number[],
  ): Promise<void> {
    const clubSectionId = await this.findDirectorConflictSectionId(
      userId,
      clubSectionIds,
    );

    if (clubSectionId) {
      throw new AppConflictException(ErrorCode.RECORD_CONFLICT, {
        reason: 'director_coordinator_same_section_conflict',
        club_section_id: clubSectionId,
      });
    }
  }

  private async findSectionScopeRows(
    clubSectionIds: number[],
  ): Promise<SectionScopeRow[]> {
    if (clubSectionIds.length === 0) return [];

    const sections = await this.prisma.club_sections.findMany({
      where: { club_section_id: { in: clubSectionIds }, active: true },
      orderBy: [{ main_club_id: 'asc' }, { club_type_id: 'asc' }],
      select: {
        club_section_id: true,
        club_type_id: true,
        club_types: { select: { name: true } },
        clubs: {
          select: {
            club_id: true,
            name: true,
            districlub_type_id: true,
            local_field_id: true,
            districts: { select: { name: true } },
            local_fields: { select: { name: true } },
          },
        },
      },
    });

    return sections.map((section) => ({
      club_section_id: section.club_section_id,
      name: section.club_types?.name ?? null,
      club_type_id: section.club_type_id,
      club_type_name: section.club_types?.name ?? null,
      club_id: section.clubs?.club_id ?? null,
      club_name: section.clubs?.name ?? null,
      district_id: section.clubs?.districlub_type_id ?? null,
      district_name: section.clubs?.districts?.name ?? null,
      local_field_id: section.clubs?.local_field_id ?? null,
      local_field_name: section.clubs?.local_fields?.name ?? null,
    }));
  }

  private activeAssignmentWindowWhere(): Prisma.coordinator_assignmentsWhereInput {
    return activeCoordinatorAssignmentWhere(this.today());
  }

  private today(): Date {
    return startOfUtcDay();
  }

  private rethrowPrismaConflict(error: unknown): void {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      throw new AppConflictException(ErrorCode.RECORD_CONFLICT);
    }
  }
}
