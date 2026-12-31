import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, coordinator_assignment_type } from '@prisma/client';
import {
  AppConflictException,
  AppException,
  AppForbiddenException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import {
  accentInsensitiveMatchSql,
  searchTokens,
} from '../common/search/accent-insensitive';
import {
  clubsWhereForActor,
  hasTerritorialRecorte,
  LOCAL_FIELD_ROLES,
  localFieldsWhereForActor,
  resolveActorTerritoryScope,
  toTerritoryId,
  type ActorTerritoryScope,
} from '../common/authorization/actor-territory-scope';
import {
  activeCoordinatorAssignmentWhere,
  activeZoneDistrictWhere,
  assignmentCoversSection,
  resolveCoordinatorAssignmentSectionIds,
  startOfUtcDay,
} from '../common/authorization/coordinator-section-scope';
import { CoordinatorScopeCache } from '../common/services/coordinator-scope-cache.service';
import type { ResolvedAuthorizationProfile } from '../common/services/authorization-context.service';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import { InstitutionalHierarchyService } from '../common/services/institutional-hierarchy.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  CoordinatorCandidatesQueryDto,
  CreateCoordinationZoneDto,
  CreateCoordinatorAssignmentDto,
  EndCoordinatorAssignmentDto,
  PutZoneDistrictsDto,
  ReplaceCoordinatorAssignmentDto,
  UpdateCoordinationZoneDto,
  UpdateCoordinatorAssignmentDto,
} from './dto';
import { GlobalRole } from '../common/authorization/roles';
import { ADMIN_SCOPE_ROLES } from '../common/authorization/role-sets';
import { businessToday } from '../common/clock/business-today';

const COORDINATOR_ROLE_NAMES = [
  GlobalRole.COORDINATOR,
  GlobalRole.ZONE_COORDINATOR,
  GlobalRole.GENERAL_COORDINATOR,
];

const DIRECTOR_ROLE_NAME = 'director';

const COORDINATOR_USER_ROLE_WHERE = {
  active: true,
  roles: { active: true, role_name: { in: COORDINATOR_ROLE_NAMES } },
} satisfies Prisma.users_rolesWhereInput;

const CANDIDATES_LIMIT = 50;

export type AssignmentStatus = 'current' | 'scheduled' | 'ended';
export type CoverageState = 'covered' | 'general_only' | 'none';

/**
 * Client-visible reason. `AppException` only echoes `data` to the client
 * (`namedArgs` feed the i18n message), so the reason travels in both.
 */
function reasonError(
  status: HttpStatus,
  reason: string,
  extra: Record<string, unknown> = {},
): AppException {
  return new AppException(
    ErrorCode.RECORD_CONFLICT,
    status,
    { reason, ...extra },
    undefined,
    { reason, ...extra },
  );
}

const conflict = (reason: string, extra?: Record<string, unknown>) =>
  reasonError(HttpStatus.CONFLICT, reason, extra);
const invalid = (reason: string, extra?: Record<string, unknown>) =>
  reasonError(HttpStatus.BAD_REQUEST, reason, extra);

const toDateOnly = (date: Date | null | undefined): string | null =>
  date ? date.toISOString().slice(0, 10) : null;

/** Derived state of an assignment; `today` is the UTC day (DATE columns). */
export function coordinatorAssignmentStatus(
  assignment: { active: boolean; start_date: Date; end_date: Date | null },
  today: Date,
): AssignmentStatus {
  if (
    !assignment.active ||
    (assignment.end_date && assignment.end_date.getTime() < today.getTime())
  ) {
    return 'ended';
  }
  return assignment.start_date.getTime() > today.getTime()
    ? 'scheduled'
    : 'current';
}

const ASSIGNMENT_INCLUDE = {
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
  creator: {
    select: { user_id: true, name: true, paternal_last_name: true },
  },
} satisfies Prisma.coordinator_assignmentsInclude;

type AssignmentRow = Prisma.coordinator_assignmentsGetPayload<{
  include: typeof ASSIGNMENT_INCLUDE;
}>;

type CoverageUserRow = {
  user_id: string;
  name: string | null;
  paternal_last_name: string | null;
  maternal_last_name: string | null;
  email: string | null;
  local_field_id: number | null;
  users_roles: Array<{ roles: { role_name: string } | null }>;
};

export type CoordinatorCandidate = {
  user_id: string;
  name: string | null;
  paternal_last_name: string | null;
  maternal_last_name: string | null;
  email: string | null;
  role_name: string;
  local_field_id: number | null;
  local_field_name: string | null;
  assignment_ids: string[];
  director_section_ids: number[];
};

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

type CoverageField = {
  local_field_id: number;
  union_id: number;
  unions: { division_id: number } | null;
};

type CoverageData = {
  sections: Array<{
    club_section_id: number;
    club_type_id: number;
    clubs: {
      club_id: number;
      name: string;
      local_field_id: number;
      districlub_type_id: number;
    } | null;
  }>;
  districts: Array<{
    districlub_type_id: number;
    name: string;
    local_field_id: number;
  }>;
  zones: Array<{
    zone_id: number;
    local_field_id: number;
    name: string;
    description: string | null;
    active: boolean;
    districts: Array<{ districlub_type_id: number }>;
  }>;
  assignments: AssignmentRow[];
  users: CoverageUserRow[];
};

@Injectable()
export class CoordinationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorizationContext: AuthorizationContextService,
    private readonly hierarchy: InstitutionalHierarchyService,
    private readonly scopeCache: CoordinatorScopeCache,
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

    const name = dto.name.trim();
    const active = dto.active ?? true;
    const districtIds = this.uniqueIds(dto.district_ids);
    if (districtIds.length > 0 && !active) {
      throw conflict('zone_inactive');
    }

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        await this.assertZoneNameFree(tx, localFieldId, name);
        const zone = await tx.coordination_zones.create({
          data: {
            local_field_id: localFieldId,
            name,
            description: dto.description?.trim() || null,
            active,
          },
        });

        if (districtIds.length > 0) {
          await this.assertDistrictsAssignable(
            tx,
            localFieldId,
            zone.zone_id,
            districtIds,
          );
          await tx.coordination_zone_districts.createMany({
            data: districtIds.map((districtId) => ({
              zone_id: zone.zone_id,
              districlub_type_id: districtId,
              active: true,
            })),
          });
        }

        return zone;
      });
      await this.scopeCache.invalidateAll();
      return created;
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
      const result = await this.prisma.$transaction(async (tx) => {
        if (dto.name !== undefined) {
          await this.assertZoneNameFree(
            tx,
            zone.local_field_id,
            dto.name.trim(),
            zoneId,
          );
        }

        const updated = await tx.coordination_zones.update({
          where: { zone_id: zoneId },
          data: {
            ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
            ...(dto.description !== undefined
              ? { description: dto.description?.trim() || null }
              : {}),
            ...(dto.active !== undefined ? { active: dto.active } : {}),
          },
        });

        // An inactive zone owns no districts: free them in the same commit.
        if (dto.active === false) {
          await tx.coordination_zone_districts.updateMany({
            where: { zone_id: zoneId, active: true },
            data: { active: false },
          });
        }

        return updated;
      });
      await this.scopeCache.invalidateAll();
      return result;
    } catch (error) {
      this.rethrowPrismaConflict(error);
      throw error;
    }
  }

  /** Leaves exactly `district_ids` as the zone's active districts. */
  async putZoneDistricts(
    actorUserId: string,
    zoneId: number,
    dto: PutZoneDistrictsDto,
  ) {
    const zone = await this.getZoneOrThrow(zoneId);
    await this.ensureActorCanEditLocalField(actorUserId, zone.local_field_id);

    if (!zone.active) {
      throw conflict('zone_inactive');
    }

    const wanted = this.uniqueIds(dto.district_ids);

    try {
      await this.prisma.$transaction(async (tx) => {
        await this.assertDistrictsAssignable(
          tx,
          zone.local_field_id,
          zoneId,
          wanted,
        );

        const memberships = await tx.coordination_zone_districts.findMany({
          where: { zone_id: zoneId },
        });
        const byDistrict = new Map(
          memberships.map((membership) => [
            membership.districlub_type_id,
            membership,
          ]),
        );

        const toDeactivate = memberships
          .filter(
            (membership) =>
              membership.active &&
              !wanted.includes(membership.districlub_type_id),
          )
          .map((membership) => membership.zone_district_id);
        if (toDeactivate.length > 0) {
          await tx.coordination_zone_districts.updateMany({
            where: { zone_district_id: { in: toDeactivate } },
            data: { active: false },
          });
        }

        const toReactivate = wanted
          .map((districtId) => byDistrict.get(districtId))
          .filter(
            (membership): membership is NonNullable<typeof membership> =>
              membership !== undefined && !membership.active,
          )
          .map((membership) => membership.zone_district_id);
        if (toReactivate.length > 0) {
          await tx.coordination_zone_districts.updateMany({
            where: { zone_district_id: { in: toReactivate } },
            data: { active: true },
          });
        }

        const toCreate = wanted.filter(
          (districtId) => !byDistrict.has(districtId),
        );
        if (toCreate.length > 0) {
          await tx.coordination_zone_districts.createMany({
            data: toCreate.map((districtId) => ({
              zone_id: zoneId,
              districlub_type_id: districtId,
              active: true,
            })),
          });
        }
      });
    } catch (error) {
      this.rethrowPrismaConflict(error);
      throw error;
    }

    await this.scopeCache.invalidateAll();

    return { zone_id: zoneId, district_ids: wanted };
  }

  async assignDistrictToZone(
    actorUserId: string,
    zoneId: number,
    districtId: number,
  ) {
    const zone = await this.getZoneOrThrow(zoneId);
    await this.ensureActorCanEditLocalField(actorUserId, zone.local_field_id);

    if (!zone.active) {
      throw conflict('zone_inactive');
    }

    const district = await this.prisma.districts.findUnique({
      where: { districlub_type_id: districtId },
      select: { districlub_type_id: true, local_field_id: true },
    });

    if (!district) {
      throw new AppNotFoundException(ErrorCode.ADMIN_DISTRICT_NOT_FOUND);
    }

    if (district.local_field_id !== zone.local_field_id) {
      throw invalid('district_local_field_mismatch');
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
      throw conflict('district_already_in_active_zone');
    }

    const existing = await this.prisma.coordination_zone_districts.findFirst({
      where: { zone_id: zoneId, districlub_type_id: districtId },
    });

    const link = existing
      ? await this.prisma.coordination_zone_districts.update({
          where: { zone_district_id: existing.zone_district_id },
          data: { active: true },
        })
      : await this.prisma.coordination_zone_districts.create({
          data: {
            zone_id: zoneId,
            districlub_type_id: districtId,
            active: true,
          },
        });
    await this.scopeCache.invalidateAll();

    return link;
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

    const link = await this.prisma.coordination_zone_districts.update({
      where: { zone_district_id: membership.zone_district_id },
      data: { active: false },
    });
    await this.scopeCache.invalidateAll();

    return link;
  }

  async listAssignments(
    actorUserId: string,
    localFieldId: number,
    active?: boolean,
  ) {
    await this.ensureActorCanReachLocalField(actorUserId, localFieldId);

    const rows = await this.prisma.coordinator_assignments.findMany({
      where: {
        local_field_id: localFieldId,
        ...(active === undefined ? {} : { active }),
      },
      orderBy: [{ active: 'desc' }, { created_at: 'desc' }],
      include: ASSIGNMENT_INCLUDE,
    });

    const today = this.today();
    return rows.map(({ creator, ...row }) => ({
      ...row,
      status: coordinatorAssignmentStatus(row, today),
      created_by: creator,
    }));
  }

  async createAssignment(
    actorUserId: string,
    localFieldId: number,
    dto: CreateCoordinatorAssignmentDto,
  ) {
    const { isSuperAdmin } = await this.ensureActorCanEditLocalField(
      actorUserId,
      localFieldId,
    );
    await this.assertLocalFieldExists(localFieldId);
    this.assertAssignmentShape(dto);
    this.assertValidDateRange(dto.start_date, dto.end_date);
    await this.assertUserCanReceiveCoordinatorAssignment(
      dto.user_id,
      isSuperAdmin ? undefined : localFieldId,
    );
    await this.assertAssignmentReferencesMatchLocalField(localFieldId, dto);

    const sectionIds = await this.resolveSectionIdsForAssignmentInput(
      localFieldId,
      dto.assignment_type,
      dto.zone_id,
      dto.club_type_id,
      dto.club_section_id,
    );
    await this.assertNoDirectorConflict(dto.user_id, sectionIds);

    const active = dto.active ?? true;

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        if (active) {
          await this.claimAssignmentSlot(tx, localFieldId, dto);
        }
        return tx.coordinator_assignments.create({
          data: {
            user_id: dto.user_id,
            local_field_id: localFieldId,
            assignment_type: dto.assignment_type,
            zone_id: dto.zone_id ?? null,
            club_type_id: dto.club_type_id ?? null,
            club_section_id: dto.club_section_id ?? null,
            active,
            start_date: dto.start_date ? new Date(dto.start_date) : undefined,
            end_date: dto.end_date ? new Date(dto.end_date) : null,
            created_by: actorUserId,
          },
        });
      });
      await this.scopeCache.invalidateAll();
      return created;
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
    const current = await this.getAssignmentOrThrow(assignmentId);

    const { isSuperAdmin } = await this.ensureActorCanEditLocalField(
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
      // `end_date: null` clears the end date; omitted keeps the current one.
      end_date:
        dto.end_date !== undefined
          ? (dto.end_date ?? undefined)
          : current.end_date?.toISOString().slice(0, 10),
    } satisfies CreateCoordinatorAssignmentDto;

    this.assertAssignmentShape(next);
    this.assertValidDateRange(next.start_date, next.end_date);
    // The same-field rule only judges who is being put in, not a date edit.
    await this.assertUserCanReceiveCoordinatorAssignment(
      next.user_id,
      dto.user_id !== undefined && !isSuperAdmin
        ? current.local_field_id
        : undefined,
    );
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

    const nextActive = dto.active ?? current.active;

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        if (nextActive) {
          await this.claimAssignmentSlot(
            tx,
            current.local_field_id,
            next,
            assignmentId,
          );
        }
        return tx.coordinator_assignments.update({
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
      });
      await this.scopeCache.invalidateAll();
      return updated;
    } catch (error) {
      this.rethrowPrismaConflict(error);
      throw error;
    }
  }

  /**
   * Ends an assignment. Scheduled: cancelled. `end_date` today or earlier:
   * closed on that date. Future `end_date`: stays active until then.
   */
  async endAssignment(
    actorUserId: string,
    assignmentId: string,
    dto: EndCoordinatorAssignmentDto,
  ) {
    const current = await this.getAssignmentOrThrow(assignmentId);
    await this.ensureActorCanEditLocalField(
      actorUserId,
      current.local_field_id,
    );

    const today = this.today();
    const patch = this.buildEndPatch(current, dto.end_date, today);

    const updated = await this.prisma.coordinator_assignments.update({
      where: { assignment_id: assignmentId },
      data: patch,
      include: ASSIGNMENT_INCLUDE,
    });
    await this.scopeCache.invalidateAll();

    return this.toAssignmentViewWithCount(updated, today);
  }

  /** Ends the assignment (as of today) and hands the same scope to someone else. */
  async replaceAssignment(
    actorUserId: string,
    assignmentId: string,
    dto: ReplaceCoordinatorAssignmentDto,
  ) {
    const current = await this.getAssignmentOrThrow(assignmentId);
    const { isSuperAdmin } = await this.ensureActorCanEditLocalField(
      actorUserId,
      current.local_field_id,
    );

    const today = this.today();
    const endPatch = this.buildEndPatch(current, undefined, today);
    const start = dto.start_date
      ? startOfUtcDay(new Date(dto.start_date))
      : today;

    await this.assertUserCanReceiveCoordinatorAssignment(
      dto.user_id,
      isSuperAdmin ? undefined : current.local_field_id,
    );
    const sectionIds = await this.resolveSectionIdsForAssignmentInput(
      current.local_field_id,
      current.assignment_type,
      current.zone_id,
      current.club_type_id,
      current.club_section_id,
    );
    await this.assertNoDirectorConflict(dto.user_id, sectionIds);

    try {
      const { ended, created } = await this.prisma.$transaction(async (tx) => {
        const endedRow = await tx.coordinator_assignments.update({
          where: { assignment_id: assignmentId },
          data: endPatch,
          include: ASSIGNMENT_INCLUDE,
        });
        const createdRow = await tx.coordinator_assignments.create({
          data: {
            user_id: dto.user_id,
            local_field_id: current.local_field_id,
            assignment_type: current.assignment_type,
            zone_id: current.zone_id,
            club_type_id: current.club_type_id,
            club_section_id: current.club_section_id,
            active: true,
            start_date: start,
            end_date: null,
            created_by: actorUserId,
          },
          include: ASSIGNMENT_INCLUDE,
        });
        return { ended: endedRow, created: createdRow };
      });
      await this.scopeCache.invalidateAll();

      return {
        ended: await this.toAssignmentViewWithCount(ended, today),
        created: await this.toAssignmentViewWithCount(created, today),
      };
    } catch (error) {
      this.rethrowPrismaConflict(error);
      throw error;
    }
  }

  // ── Coverage reads ─────────────────────────────────────────────────────────

  /** One call feeds the whole screen of a local field. */
  async getLocalFieldCoverage(actorUserId: string, localFieldId: number) {
    const field = await this.prisma.local_fields.findUnique({
      where: { local_field_id: localFieldId },
      select: this.coverageFieldSelect(),
    });
    if (!field) {
      throw new AppNotFoundException(ErrorCode.ADMIN_LOCAL_FIELD_NOT_FOUND);
    }

    const actor = await this.resolveActor(actorUserId);
    if (!this.actorReachesField(actor, field)) {
      throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
    }

    const today = this.today();
    const [data, clubTypes] = await Promise.all([
      this.loadCoverageData([localFieldId], today, true),
      this.prisma.club_types.findMany({
        where: { active: true },
        orderBy: { club_type_id: 'asc' },
        select: { club_type_id: true, name: true },
      }),
    ]);
    const computed = this.computeFieldCoverage(localFieldId, data, today);

    const unassignedIds = computed.unassignedUsers.map((u) => u.user_id);
    const directorRows = await this.findDirectorSections(
      unassignedIds,
      data.sections.map((section) => section.club_section_id),
      today,
    );
    const unassigned = this.toCandidates(
      computed.unassignedUsers,
      new Map([[localFieldId, field.name]]),
      new Map(),
      directorRows,
    );

    const assignmentsView = computed.assignments.map(({ row, count }) =>
      this.toAssignmentView(row, today, count),
    );

    return {
      local_field: {
        local_field_id: field.local_field_id,
        name: field.name,
        union_id: field.union_id,
        union_name: field.unions?.name ?? null,
      },
      today: toDateOnly(today),
      can_manage: this.actorCanManageField(actor, field),
      // Only super-admin may assign people from another local field.
      can_search_all_fields: actor.isSuperAdmin,
      club_types: clubTypes,
      summary: computed.summary,
      general: computed.general
        ? this.toAssignmentView(
            computed.general.row,
            today,
            computed.general.count,
          )
        : null,
      districts: computed.districts,
      zones: computed.zones,
      sections: computed.sections,
      assignments: assignmentsView,
      unassigned,
    };
  }

  /** Cross-field summary for the local fields the actor reaches. */
  async listCoverage(actorUserId: string) {
    const actor = await this.resolveActor(actorUserId);
    const territory = resolveActorTerritoryScope(actor.resolved);
    if (territory.level === 'open' || territory.level === 'unconfigured') {
      return { fields: [] };
    }

    const fields = await this.prisma.local_fields.findMany({
      // Deactivated fields are not territory anyone has to cover.
      where: { ...localFieldsWhereForActor(territory), active: true },
      orderBy: [{ name: 'asc' }],
      select: this.coverageFieldSelect(),
    });
    if (fields.length === 0) {
      return { fields: [] };
    }

    const today = this.today();
    const data = await this.loadCoverageData(
      fields.map((field) => field.local_field_id),
      today,
      false,
    );

    return {
      fields: fields.map((field) => {
        const computed = this.computeFieldCoverage(
          field.local_field_id,
          data,
          today,
        );
        const { summary } = computed;
        const holder = computed.general?.row.users;
        return {
          local_field_id: field.local_field_id,
          name: field.name,
          union_id: field.union_id,
          union_name: field.unions?.name ?? null,
          sections: summary.sections,
          with_coordinator: summary.with_coordinator,
          general_only: summary.general_only,
          without: summary.without,
          zones_active: summary.zones_active,
          districts: summary.districts,
          free_districts: summary.free_districts,
          assignments_current: summary.assignments_current,
          unassigned_people: summary.unassigned_people,
          general: holder
            ? {
                user_id: holder.user_id,
                name: holder.name,
                paternal_last_name: holder.paternal_last_name,
                start_date: toDateOnly(computed.general!.row.start_date),
              }
            : null,
          can_manage: this.actorCanManageField(actor, field),
        };
      }),
    };
  }

  /** People who could take an assignment: active users with a coordinator role. */
  async listCandidates(
    actorUserId: string,
    localFieldId: number,
    query: CoordinatorCandidatesQueryDto,
  ) {
    await this.assertLocalFieldExists(localFieldId);
    await this.ensureActorCanReachLocalField(actorUserId, localFieldId);
    const actor = await this.resolveActor(actorUserId);
    const allFields = query.all_fields === true && actor.isSuperAdmin;

    // Name/email search ignores case and accents («Lucia» finds «Lucía»).
    // Prisma cannot fold accents, so the matching users are found in SQL first.
    const tokens = searchTokens(query.q);
    let matchingUserIds: string[] | null = null;
    if (tokens.length > 0) {
      const matches = await this.prisma.$queryRaw<{ user_id: string }[]>(
        Prisma.sql`
          SELECT u.user_id
          FROM users u
          WHERE u.active = TRUE
            AND ${accentInsensitiveMatchSql(
              [
                'u.name',
                'u.paternal_last_name',
                'u.maternal_last_name',
                'u.email',
              ],
              tokens,
            )}`,
      );
      matchingUserIds = matches.map((match) => match.user_id);
    }

    const users = await this.prisma.users.findMany({
      where: {
        active: true,
        ...(allFields ? {} : { local_field_id: localFieldId }),
        users_roles: { some: COORDINATOR_USER_ROLE_WHERE },
        ...(matchingUserIds !== null
          ? { user_id: { in: matchingUserIds } }
          : {}),
      },
      orderBy: [
        { name: 'asc' },
        { paternal_last_name: 'asc' },
        { user_id: 'asc' },
      ],
      take: CANDIDATES_LIMIT + 1,
      select: {
        user_id: true,
        name: true,
        paternal_last_name: true,
        maternal_last_name: true,
        email: true,
        local_field_id: true,
        users_roles: {
          where: COORDINATOR_USER_ROLE_WHERE,
          select: { roles: { select: { role_name: true } } },
        },
      },
    });

    const truncated = users.length > CANDIDATES_LIMIT;
    const page = truncated ? users.slice(0, CANDIDATES_LIMIT) : users;
    const userIds = page.map((user) => user.user_id);
    const today = this.today();

    const [fieldRows, assignments, sections] = await Promise.all([
      this.prisma.local_fields.findMany({
        where: {
          local_field_id: {
            in: [
              ...new Set(
                [
                  localFieldId,
                  ...page.map((user) => user.local_field_id),
                ].filter((id): id is number => typeof id === 'number'),
              ),
            ],
          },
        },
        select: { local_field_id: true, name: true },
      }),
      this.prisma.coordinator_assignments.findMany({
        where: {
          user_id: { in: userIds },
          local_field_id: localFieldId,
          active: true,
          OR: [{ end_date: null }, { end_date: { gte: today } }],
        },
        select: { assignment_id: true, user_id: true },
      }),
      this.getSectionIdsForLocalField(localFieldId),
    ]);
    const directorRows = await this.findDirectorSections(
      userIds,
      sections,
      today,
    );

    const assignmentIdsByUser = new Map<string, string[]>();
    for (const row of assignments) {
      const list = assignmentIdsByUser.get(row.user_id) ?? [];
      list.push(row.assignment_id);
      assignmentIdsByUser.set(row.user_id, list);
    }

    return {
      items: this.toCandidates(
        page,
        new Map(fieldRows.map((row) => [row.local_field_id, row.name])),
        assignmentIdsByUser,
        directorRows,
      ),
      truncated,
    };
  }

  /** Cached: the result is shared within a request, do not mutate it. */
  async resolveCoordinatorScope(userId: string) {
    const today = this.today();
    return this.scopeCache.getOrLoad(
      userId,
      today.toISOString().slice(0, 10),
      () => this.loadCoordinatorScope(userId, today),
    );
  }

  private async loadCoordinatorScope(userId: string, today: Date) {
    const assignments = await this.prisma.coordinator_assignments.findMany({
      where: {
        user_id: userId,
        ...activeCoordinatorAssignmentWhere(today),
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
    return [...scope.club_section_ids];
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

  // ── Coverage internals ─────────────────────────────────────────────────────

  private coverageFieldSelect() {
    return {
      local_field_id: true,
      name: true,
      union_id: true,
      unions: { select: { name: true, division_id: true } },
    } satisfies Prisma.local_fieldsSelect;
  }

  /**
   * Everything the coverage views need, in a handful of batched queries for ALL
   * the given local fields (never per field, never per assignment). With
   * `history: false` only open assignments (current + scheduled) are loaded.
   */
  private async loadCoverageData(
    localFieldIds: number[],
    today: Date,
    history: boolean,
  ): Promise<CoverageData> {
    const [sections, districts, zones, assignments, users] = await Promise.all([
      this.prisma.club_sections.findMany({
        where: {
          active: true,
          clubs: {
            is: { active: true, local_field_id: { in: localFieldIds } },
          },
        },
        select: {
          club_section_id: true,
          club_type_id: true,
          clubs: {
            select: {
              club_id: true,
              name: true,
              local_field_id: true,
              districlub_type_id: true,
            },
          },
        },
      }),
      this.prisma.districts.findMany({
        where: { active: true, local_field_id: { in: localFieldIds } },
        orderBy: { name: 'asc' },
        select: { districlub_type_id: true, name: true, local_field_id: true },
      }),
      this.prisma.coordination_zones.findMany({
        where: { local_field_id: { in: localFieldIds } },
        orderBy: [{ active: 'desc' }, { name: 'asc' }],
        select: {
          zone_id: true,
          local_field_id: true,
          name: true,
          description: true,
          active: true,
          districts: {
            where: activeZoneDistrictWhere(),
            select: { districlub_type_id: true },
          },
        },
      }),
      this.prisma.coordinator_assignments.findMany({
        where: {
          local_field_id: { in: localFieldIds },
          ...(history
            ? {}
            : {
                active: true,
                OR: [{ end_date: null }, { end_date: { gte: today } }],
              }),
        },
        orderBy: [{ created_at: 'desc' }],
        include: ASSIGNMENT_INCLUDE,
      }),
      this.prisma.users.findMany({
        where: {
          active: true,
          local_field_id: { in: localFieldIds },
          users_roles: { some: COORDINATOR_USER_ROLE_WHERE },
        },
        orderBy: [{ name: 'asc' }, { paternal_last_name: 'asc' }],
        select: {
          user_id: true,
          name: true,
          paternal_last_name: true,
          maternal_last_name: true,
          email: true,
          local_field_id: true,
          users_roles: {
            where: COORDINATOR_USER_ROLE_WHERE,
            select: { roles: { select: { role_name: true } } },
          },
        },
      }),
    ]);

    return { sections, districts, zones, assignments, users };
  }

  /** Pure in-memory math over the batch; reuses the one expansion rule. */
  private computeFieldCoverage(
    localFieldId: number,
    data: CoverageData,
    today: Date,
  ) {
    const sections = data.sections
      .filter((section) => section.clubs?.local_field_id === localFieldId)
      .map((section) => ({
        club_section_id: section.club_section_id,
        club_type_id: section.club_type_id,
        local_field_id: localFieldId,
        district_id: section.clubs?.districlub_type_id ?? null,
        club_id: section.clubs?.club_id ?? 0,
        club_name: section.clubs?.name ?? '',
      }));
    const districts = data.districts.filter(
      (district) => district.local_field_id === localFieldId,
    );
    const zones = data.zones.filter(
      (zone) => zone.local_field_id === localFieldId,
    );
    const rows = data.assignments.filter(
      (row) => row.local_field_id === localFieldId,
    );
    const users = data.users.filter(
      (user) => user.local_field_id === localFieldId,
    );

    const zoneIdByDistrict = new Map<number, number>();
    for (const zone of zones) {
      if (!zone.active) continue;
      for (const membership of zone.districts) {
        zoneIdByDistrict.set(membership.districlub_type_id, zone.zone_id);
      }
    }

    const statusOf = new Map<string, AssignmentStatus>();
    for (const row of rows) {
      statusOf.set(row.assignment_id, coordinatorAssignmentStatus(row, today));
    }
    const current = rows.filter(
      (row) => statusOf.get(row.assignment_id) === 'current',
    );

    const counted = rows.map((row) => ({
      row,
      count:
        statusOf.get(row.assignment_id) === 'current'
          ? sections.filter((section) =>
              assignmentCoversSection(row, section, zoneIdByDistrict),
            ).length
          : 0,
    }));

    const generalRow =
      current.find(
        (row) => row.assignment_type === coordinator_assignment_type.GENERAL,
      ) ?? null;

    let withCoordinator = 0;
    let generalOnly = 0;
    let without = 0;
    const sectionsView = sections.map((section) => {
      const coveredBy = current
        .filter(
          (row) =>
            row.assignment_type !== coordinator_assignment_type.GENERAL &&
            assignmentCoversSection(row, section, zoneIdByDistrict),
        )
        .map((row) => row.assignment_id);
      const coverage: CoverageState =
        coveredBy.length > 0 ? 'covered' : generalRow ? 'general_only' : 'none';
      if (coverage === 'covered') withCoordinator += 1;
      else if (coverage === 'general_only') generalOnly += 1;
      else without += 1;
      return {
        club_section_id: section.club_section_id,
        club_id: section.club_id,
        club_name: section.club_name,
        club_type_id: section.club_type_id,
        district_id: section.district_id,
        zone_id:
          section.district_id === null
            ? null
            : (zoneIdByDistrict.get(section.district_id) ?? null),
        coverage,
        covered_by: coveredBy,
      };
    });

    const tally = (districtIds: ReadonlySet<number>) => {
      const inScope = sections.filter(
        (section) =>
          section.district_id !== null && districtIds.has(section.district_id),
      );
      return {
        clubs: new Set(inScope.map((section) => section.club_id)).size,
        sections: inScope.length,
      };
    };

    const districtsView = districts.map((district) => ({
      district_id: district.districlub_type_id,
      name: district.name,
      zone_id: zoneIdByDistrict.get(district.districlub_type_id) ?? null,
      ...tally(new Set([district.districlub_type_id])),
    }));

    const zonesView = zones.map((zone) => {
      const districtIds = zone.districts.map((m) => m.districlub_type_id);
      return {
        zone_id: zone.zone_id,
        name: zone.name,
        description: zone.description,
        active: zone.active,
        district_ids: districtIds,
        ...tally(new Set(districtIds)),
      };
    });

    const rank: Record<AssignmentStatus, number> = {
      current: 0,
      scheduled: 1,
      ended: 2,
    };
    const endedAt = (row: AssignmentRow) =>
      (row.end_date ?? row.start_date).getTime();
    const ordered = [...counted].sort((left, right) => {
      const leftStatus = statusOf.get(left.row.assignment_id) ?? 'ended';
      const rightStatus = statusOf.get(right.row.assignment_id) ?? 'ended';
      if (leftStatus !== rightStatus)
        return rank[leftStatus] - rank[rightStatus];
      if (leftStatus === 'ended') return endedAt(right.row) - endedAt(left.row);
      return right.row.created_at.getTime() - left.row.created_at.getTime();
    });

    const busyUsers = new Set(
      rows
        .filter((row) => statusOf.get(row.assignment_id) !== 'ended')
        .map((row) => row.user_id),
    );
    const unassignedUsers = users.filter(
      (user) => !busyUsers.has(user.user_id),
    );

    return {
      summary: {
        clubs: new Set(sections.map((section) => section.club_id)).size,
        sections: sections.length,
        with_coordinator: withCoordinator,
        general_only: generalOnly,
        without,
        districts: districts.length,
        free_districts: districtsView.filter((d) => d.zone_id === null).length,
        zones_active: zones.filter((zone) => zone.active).length,
        assignments_current: current.length,
        unassigned_people: unassignedUsers.length,
      },
      general: generalRow
        ? {
            row: generalRow,
            count: counted.find((c) => c.row === generalRow)?.count ?? 0,
          }
        : null,
      districts: districtsView,
      zones: zonesView,
      sections: sectionsView,
      assignments: ordered,
      unassignedUsers,
    };
  }

  private async findDirectorSections(
    userIds: string[],
    clubSectionIds: number[],
    today: Date,
  ): Promise<Array<{ user_id: string; club_section_id: number | null }>> {
    if (userIds.length === 0 || clubSectionIds.length === 0) return [];
    return this.prisma.club_role_assignments.findMany({
      where: {
        user_id: { in: userIds },
        active: true,
        status: 'active',
        club_section_id: { in: clubSectionIds },
        start_date: { lte: today },
        OR: [{ end_date: null }, { end_date: { gte: today } }],
        roles: { role_name: DIRECTOR_ROLE_NAME, active: true },
      },
      select: { user_id: true, club_section_id: true },
    });
  }

  private toCandidates(
    users: CoverageUserRow[],
    fieldNames: ReadonlyMap<number, string>,
    assignmentIdsByUser: ReadonlyMap<string, string[]>,
    directorRows: Array<{ user_id: string; club_section_id: number | null }>,
  ): CoordinatorCandidate[] {
    const directorByUser = new Map<string, number[]>();
    for (const row of directorRows) {
      if (row.club_section_id === null) continue;
      const list = directorByUser.get(row.user_id) ?? [];
      list.push(row.club_section_id);
      directorByUser.set(row.user_id, list);
    }

    return users.map((user) => ({
      user_id: user.user_id,
      name: user.name,
      paternal_last_name: user.paternal_last_name,
      maternal_last_name: user.maternal_last_name,
      email: user.email,
      role_name: this.toBackfillCandidate({ ...user }).role_name,
      local_field_id: user.local_field_id,
      local_field_name:
        user.local_field_id === null
          ? null
          : (fieldNames.get(user.local_field_id) ?? null),
      assignment_ids: assignmentIdsByUser.get(user.user_id) ?? [],
      director_section_ids: directorByUser.get(user.user_id) ?? [],
    }));
  }

  private toAssignmentView(
    row: AssignmentRow,
    today: Date,
    sectionsCount: number,
  ) {
    const section = row.club_sections;
    return {
      assignment_id: row.assignment_id,
      assignment_type: row.assignment_type,
      zone_id: row.zone_id,
      club_type_id: row.club_type_id,
      club_section_id: row.club_section_id,
      active: row.active,
      start_date: toDateOnly(row.start_date),
      end_date: toDateOnly(row.end_date),
      status: coordinatorAssignmentStatus(row, today),
      sections_count: sectionsCount,
      user: row.users,
      zone: row.coordination_zones
        ? {
            zone_id: row.coordination_zones.zone_id,
            name: row.coordination_zones.name,
            active: row.coordination_zones.active,
          }
        : null,
      club_type: row.club_types
        ? {
            club_type_id: row.club_types.club_type_id,
            name: row.club_types.name,
          }
        : null,
      club_section: section
        ? {
            club_section_id: section.club_section_id,
            club_id: section.clubs?.club_id ?? null,
            club_name: section.clubs?.name ?? null,
            club_type_id: section.club_type_id,
            club_type_name: section.club_types?.name ?? null,
          }
        : null,
      created_at: row.created_at,
      created_by: row.creator,
    };
  }

  /** Single-row responses (end / replace): count the sections it covers today. */
  private async toAssignmentViewWithCount(row: AssignmentRow, today: Date) {
    const count =
      coordinatorAssignmentStatus(row, today) === 'current'
        ? (
            await this.resolveSectionIdsForAssignmentInput(
              row.local_field_id,
              row.assignment_type,
              row.zone_id,
              row.club_type_id,
              row.club_section_id,
            )
          ).length
        : 0;
    return this.toAssignmentView(row, today, count);
  }

  private buildEndPatch(
    current: {
      active: boolean;
      start_date: Date;
      end_date: Date | null;
    },
    endDate: string | undefined,
    today: Date,
  ): Prisma.coordinator_assignmentsUpdateInput {
    if (coordinatorAssignmentStatus(current, today) === 'ended') {
      throw conflict('assignment_already_ended');
    }

    // Scheduled: cancelled before it ever started.
    if (current.start_date.getTime() > today.getTime()) {
      return { active: false, end_date: current.start_date };
    }

    const end = endDate ? startOfUtcDay(new Date(endDate)) : today;
    if (end.getTime() < current.start_date.getTime()) {
      throw invalid('invalid_date_range');
    }

    return end.getTime() <= today.getTime()
      ? { active: false, end_date: end }
      : { end_date: end };
  }

  private async getAssignmentOrThrow(assignmentId: string) {
    const assignment = await this.prisma.coordinator_assignments.findUnique({
      where: { assignment_id: assignmentId },
    });

    if (!assignment) {
      throw new AppNotFoundException(ErrorCode.RECORD_NOT_FOUND);
    }

    return assignment;
  }

  /**
   * Inside the writing transaction: switches off the expired rows still holding
   * the slot, then 409s with the holder if a live row remains.
   */
  private async claimAssignmentSlot(
    tx: Prisma.TransactionClient,
    localFieldId: number,
    shape: {
      assignment_type: coordinator_assignment_type;
      zone_id?: number | null;
      club_type_id?: number | null;
      club_section_id?: number | null;
    },
    excludeAssignmentId?: string,
  ): Promise<void> {
    const slot: Prisma.coordinator_assignmentsWhereInput = {
      assignment_type: shape.assignment_type,
      active: true,
      ...(excludeAssignmentId
        ? { assignment_id: { not: excludeAssignmentId } }
        : {}),
    };
    let reason: string;

    if (shape.assignment_type === coordinator_assignment_type.GENERAL) {
      slot.local_field_id = localFieldId;
      reason = 'general_slot_taken';
    } else if (shape.assignment_type === coordinator_assignment_type.ZONE) {
      slot.zone_id = shape.zone_id ?? 0;
      slot.club_type_id = shape.club_type_id ?? 0;
      reason = 'zone_type_slot_taken';
    } else {
      slot.club_section_id = shape.club_section_id ?? 0;
      reason = 'section_slot_taken';
    }

    await tx.coordinator_assignments.updateMany({
      where: { ...slot, end_date: { lt: this.today() } },
      data: { active: false },
    });

    const holder = await tx.coordinator_assignments.findFirst({
      where: slot,
      select: { assignment_id: true },
    });
    if (holder) {
      throw conflict(reason, { holder_assignment_id: holder.assignment_id });
    }
  }

  private uniqueIds(ids?: number[]): number[] {
    return [...new Set(ids ?? [])];
  }

  private async assertZoneNameFree(
    tx: Prisma.TransactionClient,
    localFieldId: number,
    name: string,
    exceptZoneId?: number,
  ): Promise<void> {
    const taken = await tx.coordination_zones.findFirst({
      where: {
        local_field_id: localFieldId,
        name,
        ...(exceptZoneId !== undefined
          ? { zone_id: { not: exceptZoneId } }
          : {}),
      },
      select: { zone_id: true },
    });
    if (taken) {
      throw conflict('zone_name_taken');
    }
  }

  /** Districts exist, belong to the field and are not in another active zone. */
  private async assertDistrictsAssignable(
    tx: Prisma.TransactionClient,
    localFieldId: number,
    zoneId: number,
    districtIds: number[],
  ): Promise<void> {
    if (districtIds.length === 0) return;

    const districts = await tx.districts.findMany({
      where: { districlub_type_id: { in: districtIds } },
      select: { districlub_type_id: true, local_field_id: true },
    });
    if (districts.length !== districtIds.length) {
      throw new AppNotFoundException(ErrorCode.ADMIN_DISTRICT_NOT_FOUND);
    }
    if (
      districts.some((district) => district.local_field_id !== localFieldId)
    ) {
      throw invalid('district_local_field_mismatch');
    }

    const elsewhere = await tx.coordination_zone_districts.findFirst({
      where: {
        districlub_type_id: { in: districtIds },
        active: true,
        zone_id: { not: zoneId },
      },
      select: { districlub_type_id: true },
    });
    if (elsewhere) {
      throw conflict('district_already_in_active_zone', {
        district_id: elsewhere.districlub_type_id,
      });
    }
  }

  private async resolveActor(actorUserId: string) {
    const resolved =
      await this.authorizationContext.resolveUserAuthorization(actorUserId);
    const roleNames = new Set(
      (resolved.authorization?.grants?.global_roles ?? []).map((grant) =>
        grant.role_name.trim().toLowerCase(),
      ),
    );
    return {
      resolved,
      isSuperAdmin: roleNames.has(GlobalRole.SUPER_ADMIN),
      canWriteRole:
        ADMIN_SCOPE_ROLES.some((role) => roleNames.has(role)) ||
        [...LOCAL_FIELD_ROLES].some((role) => roleNames.has(role)),
    };
  }

  private actorReachesField(
    actor: { resolved: ResolvedAuthorizationProfile },
    field: CoverageField,
  ): boolean {
    return this.authorizationContext.canAccessHierarchyScope(
      actor.resolved,
      {
        division_id: field.unions?.division_id ?? null,
        union_id: field.union_id,
        local_field_id: field.local_field_id,
      },
      'current-write',
    );
  }

  private actorCanManageField(
    actor: { resolved: ResolvedAuthorizationProfile; canWriteRole: boolean },
    field: CoverageField,
  ): boolean {
    return actor.canWriteRole && this.actorReachesField(actor, field);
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
  ): Promise<{ isSuperAdmin: boolean }> {
    const actor = await this.resolveActor(actorUserId);
    if (!actor.canWriteRole) {
      throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
    }
    await this.ensureActorCanReachLocalField(actorUserId, localFieldId);
    return { isSuperAdmin: actor.isSuperAdmin };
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

    throw invalid('invalid_coordinator_assignment_shape');
  }

  private assertValidDateRange(startDate?: string, endDate?: string): void {
    if (!startDate || !endDate) return;

    if (new Date(endDate).getTime() < new Date(startDate).getTime()) {
      throw invalid('invalid_date_range');
    }
  }

  /** `sameLocalFieldId`: the person must belong to that field (not for super-admin). */
  private async assertUserCanReceiveCoordinatorAssignment(
    userId: string,
    sameLocalFieldId?: number,
  ): Promise<void> {
    const user = await this.prisma.users.findUnique({
      where: { user_id: userId },
      select: {
        user_id: true,
        local_field_id: true,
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
      throw invalid('user_missing_coordinator_role');
    }

    if (
      sameLocalFieldId !== undefined &&
      user.local_field_id !== sameLocalFieldId
    ) {
      throw invalid('user_local_field_mismatch');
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
        throw invalid('zone_local_field_mismatch');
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
      throw invalid('section_local_field_mismatch');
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
      throw conflict('director_coordinator_same_section_conflict', {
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
    return businessToday();
  }

  /** Safety net for races: maps the violated unique index to a client reason. */
  private rethrowPrismaConflict(error: unknown): void {
    if (!(
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    )) {
      return;
    }

    const rawTarget = error.meta?.target;
    const target = (
      Array.isArray(rawTarget) ? rawTarget.join(',') : String(rawTarget ?? '')
    ).toLowerCase();

    const reason = target.includes('uq_coordinator_general')
      ? 'general_slot_taken'
      : target.includes('uq_coordinator_zone_type')
        ? 'zone_type_slot_taken'
        : target.includes('uq_coordinator_section')
          ? 'section_slot_taken'
          : target.includes('uq_coordination_zones_lf_name')
            ? 'zone_name_taken'
            : target.includes('uq_coordination_zone_district')
              ? 'district_already_in_active_zone'
              : undefined;

    throw reason
      ? conflict(reason)
      : new AppConflictException(ErrorCode.RECORD_CONFLICT);
  }
}
