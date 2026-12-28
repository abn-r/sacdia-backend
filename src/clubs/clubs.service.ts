import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { isUUID } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma } from '@prisma/client';
import {
  accentInsensitiveMatchSql,
  searchTokens,
} from '../common/search/accent-insensitive';
import {
  CreateClubDto,
  UpdateClubDto,
  CreateClubSectionDto,
  UpdateClubSectionDto,
  AssignRoleDto,
  UpdateRoleAssignmentDto,
  DirectorInitialAssignmentDto,
  DirectorSuccessionDto,
} from './dto';
import {
  PaginationDto,
  PaginatedResult,
  createPaginatedResult,
} from '../common/dto/pagination.dto';
import {
  FILE_STORAGE_SERVICE,
  StorageBucketAlias,
} from '../common/services/file-storage.service';
import type { FileStorageService } from '../common/services/file-storage.service';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import type { ListByClubResult } from '../audit-logs/audit-logs.service';
import { CriticalAuditWriterService } from '../audit-logs/critical-audit-writer.service';
import type {
  AuditJson,
  CriticalAuditEvent,
} from '../audit-logs/critical-audit-writer.service';
import { getAuditCorrelationId } from '../audit-logs/audit-request-context';
import { SectionRoleMutationPolicy } from '../common/authorization/section-role-mutation.policy';
import { TemporalContextFactory } from '../common/clock/temporal-context.factory';
import { classifyLocalFieldTimezone } from '../common/validators/iana-timezone.validator';
import {
  AppBadRequestException,
  AppConflictException,
  AppForbiddenException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { findSectionReference } from '../common/reference-data/reference-data';
import { forgetReferenceData } from '../common/reference-data/reference-memory';
import {
  clubTypeSectionName,
  findMasterGuidesClubTypeId,
  isMasterGuidesClubType,
} from './section-display';
import {
  assertClubListFiltersInActorScope,
  assertLocalFieldInActorScope,
  clubsWhereForActor,
  resolveActorTerritoryScope,
} from '../common/authorization/actor-territory-scope';
import type { AuthorizationSnapshot } from '../common/services/authorization-context.service';
import {
  ECCLESIASTICAL_YEAR_TIMEZONE,
  EcclesiasticalYearService,
} from '../common/services/ecclesiastical-year.service';
import { ClubRoleEligibilityService } from '../club-role-eligibility/club-role-eligibility.service';
import { VISIBLE_DEPENDENT } from '../guardianships/guardianship-queries';
import { assertAssignmentActivationAllowed } from '../membership-requests/assignment-activation-gate';
import { GlobalRole, ClubRole } from '../common/authorization/roles';
import { effectiveMaxPerSection } from './club-role-rules';
import { DEFAULT_AGE_TIMEZONE, ageToday } from '../common/age/age.util';
import { assertServiceRoleAssignable } from './club-role-candidates.queries';
import { RoleRequirementService } from '../role-requirements/role-requirement.service';
import { ReviewerScopeService } from '../common/authorization/reviewer-scope.service';
import {
  clubSectionIdsWithPermission,
  clubSectionScopeWhere,
} from '../common/authorization/actor-section-scope';
import { ClubListSignalsService } from './club-list-signals.service';
import { CoordinatorScopeCache } from '../common/services/coordinator-scope-cache.service';
import {
  CLUB_LIST_INCLUDE,
  type ClubListSignalFilter,
} from './club-list-signals.types';
import type { ResolvedAuthorizationProfile } from '../common/services/authorization-context.service';
import { businessToday } from '../common/clock/business-today';

/**
 * How `GET /clubs` scopes the list.
 * - `directory` (default): the club picker of post-registration. Territorial
 *   roles get their territory; everyone else sees every club.
 * - `managed`: the admin panel list. Territorial roles get their territory too,
 *   but an actor without one (coordinators, pastor, club roles) sees only the
 *   clubs it covers, never the whole directory.
 */
export type ClubListMode = 'directory' | 'managed';

/** Permission a role must carry for its clubs to count in the managed list. */
const MANAGED_LIST_PERMISSION = 'clubs:read';

const MATCH_NO_CLUB: Prisma.clubsWhereInput = { club_id: { in: [] } };

export type ClubListFilters = {
  localFieldId?: number;
  districtId?: number;
  churchId?: number;
  active?: boolean;
  search?: string;
};

@Injectable()
export class ClubsService {
  private readonly logger = new Logger(ClubsService.name);
  private static readonly PRIVATE_ASSET_URL_TTL_SECONDS = 300;
  constructor(
    private readonly prisma: PrismaService,
    @Inject(FILE_STORAGE_SERVICE)
    private readonly fileStorage: FileStorageService,
    private readonly authorizationContext: AuthorizationContextService,
    private readonly notificationsService: NotificationsService,
    private readonly auditLogs: AuditLogsService,
    private readonly ecclesiasticalYear: EcclesiasticalYearService,
    private readonly roleEligibility: ClubRoleEligibilityService,
    private readonly criticalAudit: CriticalAuditWriterService,
    private readonly sectionRoleMutation: SectionRoleMutationPolicy,
    private readonly temporalContexts: TemporalContextFactory,
    private readonly roleRequirements: RoleRequirementService,
    private readonly reviewerScope: ReviewerScopeService,
    private readonly scopeCache: CoordinatorScopeCache,
    // Optional so the specs of the plain list need not provide it.
    @Optional() private readonly listSignals?: ClubListSignalsService,
  ) {}

  // ========================================
  // CLUBS - CRUD
  // ========================================

  async findAll(
    filters?: ClubListFilters,
    pagination?: PaginationDto,
    actorUserId?: string,
    mode: ClubListMode = 'directory',
  ): Promise<PaginatedResult<any>> {
    const { where } = await this.resolveListScope(filters, actorUserId, mode);

    const [data, total] = await Promise.all([
      this.prisma.clubs.findMany({
        where,
        include: CLUB_LIST_INCLUDE,
        orderBy: { name: 'asc' },
        skip: pagination?.skip ?? 0,
        take: pagination?.take ?? 20,
      }),
      this.prisma.clubs.count({ where }),
    ]);

    return createPaginatedResult(
      data,
      total,
      pagination ?? new PaginationDto(),
    );
  }

  /**
   * The managed list with its signals (`include=signals`): the clubs of the
   * managed scope with their pending steps and the counts of every tab. The
   * scope, filters and search are the ones of `findAll` in managed mode.
   */
  async findAllWithSignals(
    filters: ClubListFilters | undefined,
    pagination: PaginationDto | undefined,
    actorUserId: string | undefined,
    signal: ClubListSignalFilter,
  ) {
    if (!this.listSignals) {
      throw new Error('ClubListSignalsService is not available');
    }
    const { where, scopeWhere, sectionWhere, listScope, resolved } =
      await this.resolveListScope(filters, actorUserId, 'managed');
    return this.listSignals.list({
      where,
      scopeWhere,
      listScope,
      sectionWhere,
      resolved,
      pagination: pagination ?? new PaginationDto(),
      signal,
    });
  }

  /**
   * The `where` of a club list for the actor. `sectionWhere` narrows each
   * club's sections to the ones the actor covers (managed mode, a coordinator
   * or club role); null means every section of a listed club.
   */
  private async resolveListScope(
    filters: ClubListFilters | undefined,
    actorUserId: string | undefined,
    mode: ClubListMode,
  ): Promise<{
    where: Prisma.clubsWhereInput;
    /** The actor's territory/coverage alone, without the client filters. */
    scopeWhere: Prisma.clubsWhereInput;
    sectionWhere: Prisma.club_sectionsWhereInput | null;
    /** `covered`: resolved through the actor's coverage (no territorial tier). */
    listScope: 'covered' | 'all';
    resolved: ResolvedAuthorizationProfile | null;
  }> {
    const clientWhere: Prisma.clubsWhereInput = {
      ...(filters?.localFieldId && { local_field_id: filters.localFieldId }),
      ...(filters?.districtId && {
        districlub_type_id: filters.districtId,
      }),
      ...(filters?.churchId && { church_id: filters.churchId }),
      ...(filters?.active !== undefined && { active: filters.active }),
      ...(await this.buildClubListSearchWhere(filters?.search)),
    };

    let where: Prisma.clubsWhereInput = clientWhere;
    let scopeWhere: Prisma.clubsWhereInput = {};
    let sectionWhere: Prisma.club_sectionsWhereInput | null = null;
    let listScope: 'covered' | 'all' = 'all';
    let resolved: ResolvedAuthorizationProfile | null = null;

    if (actorUserId && isUUID(actorUserId, 'all')) {
      resolved =
        await this.authorizationContext.resolveUserAuthorization(actorUserId);
      const scope = resolveActorTerritoryScope(resolved);
      await assertClubListFiltersInActorScope(this.prisma, scope, filters);
      let territorialWhere: Prisma.clubsWhereInput;
      if (mode === 'managed' && scope.level === 'open') {
        const covered = await this.coveredClubsScope(actorUserId, resolved);
        territorialWhere = covered.where;
        sectionWhere = covered.sectionWhere;
        listScope = covered.all ? 'all' : 'covered';
      } else {
        territorialWhere = clubsWhereForActor(scope);
      }
      scopeWhere = territorialWhere;
      where =
        Object.keys(territorialWhere).length === 0
          ? clientWhere
          : { AND: [territorialWhere, clientWhere] };
    }

    return { where, scopeWhere, sectionWhere, listScope, resolved };
  }

  /**
   * Clubs an actor without a territorial tier covers, for the managed list:
   * the sections of its coordinator assignments, the districts it serves as
   * pastor and the sections of its own operational club assignments. Only
   * roles that carry `clubs:read` count. No coverage matches no club.
   */
  private async coveredClubsScope(
    actorUserId: string,
    resolved: ResolvedAuthorizationProfile,
  ): Promise<{
    where: Prisma.clubsWhereInput;
    sectionWhere: Prisma.club_sectionsWhereInput | null;
    all: boolean;
  }> {
    const channels = await this.reviewerScope.resolveReviewerChannels(
      actorUserId,
      MANAGED_LIST_PERMISSION,
      { everywhere: [] },
    );
    const scope = this.reviewerScope.combinedScope(channels);
    if (scope?.all) {
      return { where: {}, sectionWhere: null, all: true };
    }

    const sectionIds = new Set<number>(scope?.sectionIds ?? []);
    for (const id of clubSectionIdsWithPermission(
      resolved,
      MANAGED_LIST_PERMISSION,
    )) {
      sectionIds.add(id);
    }

    const branches: Prisma.clubsWhereInput[] = [];
    if (scope?.clubs) {
      branches.push(scope.clubs);
    }
    if (sectionIds.size > 0) {
      branches.push({
        club_sections: {
          some: {
            club_section_id: { in: [...sectionIds].sort((a, b) => a - b) },
          },
        },
      });
    }

    if (branches.length === 0) {
      return { where: MATCH_NO_CLUB, sectionWhere: null, all: false };
    }
    return {
      where: branches.length === 1 ? branches[0] : { OR: branches },
      all: false,
      // A club reached only through its sections lists only those sections.
      sectionWhere: clubSectionScopeWhere({
        all: false,
        sectionIds: [...sectionIds].sort((a, b) => a - b),
        clubs: scope?.clubs ?? null,
      }),
    };
  }

  // Matches the club name or the name of its church, district or local
  // field, so the admin list search keeps working across every page.
  private async buildClubListSearchWhere(
    search: string | undefined,
  ): Promise<Prisma.clubsWhereInput> {
    const tokens = searchTokens(search);
    if (tokens.length === 0) return {};
    // Prisma cannot fold accents, so the matching clubs are found in SQL first.
    const matches = await this.prisma.$queryRaw<{ club_id: number }[]>(
      Prisma.sql`SELECT c.club_id FROM clubs c
        LEFT JOIN churches ch ON ch.church_id = c.church_id
        LEFT JOIN districts d ON d.districlub_type_id = c.districlub_type_id
        LEFT JOIN local_fields lf ON lf.local_field_id = c.local_field_id
        WHERE ${accentInsensitiveMatchSql(
          ['c.name', 'ch.name', 'd.name', 'lf.name'],
          tokens,
        )}`,
    );
    return { club_id: { in: matches.map((match) => match.club_id) } };
  }

  /**
   * `sectionIds` narrows `club_sections` to those sections (a coordinator's
   * covered sections); undefined returns every section of the club.
   */
  async findOne(clubId: number, sectionIds?: number[]) {
    // Sections load beside the club instead of nested under it: Prisma runs
    // one round trip per include level, so nesting cost a third wave.
    const [club, clubSections] = await Promise.all([
      this.prisma.clubs.findUnique({
        where: { club_id: clubId },
        include: {
          churches: true,
          districts: true,
          local_fields: true,
        },
      }),
      this.prisma.club_sections.findMany({
        where: {
          main_club_id: clubId,
          ...(sectionIds ? { club_section_id: { in: sectionIds } } : {}),
        },
        include: {
          club_types: { select: { club_type_id: true, name: true } },
        },
      }),
    ]);

    if (!club) {
      throw new AppNotFoundException(ErrorCode.CLUB_NOT_FOUND);
    }

    // 'covered': the reader is a coordinator and club_sections holds only the
    // sections their scope covers, so a missing type is not "not created".
    return {
      ...club,
      club_sections: clubSections,
      sections_scope: sectionIds ? ('covered' as const) : ('all' as const),
    };
  }

  async create(
    dto: CreateClubDto,
    authorization?: AuthorizationSnapshot,
    actorUserId?: string,
  ) {
    if (authorization) {
      await assertLocalFieldInActorScope(
        this.prisma,
        dto.local_field_id,
        resolveActorTerritoryScope(authorization),
      );
    }

    const enabledIds = [
      ...new Set(
        (dto.enabled_club_type_ids ?? []).filter(
          (id) => Number.isInteger(id) && id > 0,
        ),
      ),
    ];

    const catalogTypes = await this.prisma.club_types.findMany({
      where: { active: true },
      select: { club_type_id: true, name: true },
      orderBy: { club_type_id: 'asc' },
    });

    if (catalogTypes.length === 0) {
      throw new AppBadRequestException(ErrorCode.CLUB_TYPE_NOT_FOUND);
    }

    const catalogIds = new Set(catalogTypes.map((type) => type.club_type_id));
    for (const id of enabledIds) {
      if (!catalogIds.has(id)) {
        throw new AppBadRequestException(ErrorCode.CLUB_TYPE_NOT_FOUND);
      }
    }

    const masterGuidesTypeId = findMasterGuidesClubTypeId(catalogTypes);
    if (
      masterGuidesTypeId != null &&
      !enabledIds.includes(masterGuidesTypeId)
    ) {
      enabledIds.push(masterGuidesTypeId);
    }

    if (enabledIds.length === 0) {
      throw new AppBadRequestException(ErrorCode.CLUB_SECTION_TYPES_REQUIRED);
    }

    await this.assertLocationConsistent({
      local_field_id: dto.local_field_id,
      districlub_type_id: dto.districlub_type_id,
      church_id: dto.church_id,
    });

    const club = await this.prisma.$transaction(async (tx) => {
      const created = await tx.clubs.create({
        data: {
          name: dto.name,
          description: dto.description,
          local_field_id: dto.local_field_id,
          districlub_type_id: dto.districlub_type_id,
          church_id: dto.church_id,
          address: dto.address,
          coordinates: dto.coordinates || { lat: 0, lng: 0 },
          active: true,
        },
      });

      await tx.club_sections.createMany({
        data: catalogTypes.map((type) => ({
          main_club_id: created.club_id,
          club_type_id: type.club_type_id,
          active: enabledIds.includes(type.club_type_id),
          souls_target: 1,
          fee: 0,
        })),
      });

      return created;
    });
    forgetReferenceData(this.prisma, 'clubs');
    await this.scopeCache.invalidateAll();

    void this.auditLogs
      .recordEvent({
        entity_type: 'club',
        entity_id: String(club.club_id),
        action: 'CREATED',
        club_id: club.club_id,
        actor_user_id: actorUserId,
        summary: `Club creado: ${club.name}`,
      })
      .catch((err: unknown) =>
        this.logger.warn(`[AuditLogs] create hook error: ${String(err)}`),
      );

    return club;
  }

  /**
   * The district must belong to the local field and the church to the
   * district. Callers that resolve them by name (bulk import) could otherwise
   * store a club with a mixed-up location.
   */
  private async assertLocationConsistent(location: {
    local_field_id: number;
    districlub_type_id: number;
    church_id: number;
  }) {
    const [district, church] = await Promise.all([
      this.prisma.districts.findUnique({
        where: { districlub_type_id: location.districlub_type_id },
        select: { local_field_id: true },
      }),
      this.prisma.churches.findUnique({
        where: { church_id: location.church_id },
        select: { districlub_type_id: true },
      }),
    ]);
    if (
      !district ||
      !church ||
      district.local_field_id !== location.local_field_id ||
      church.districlub_type_id !== location.districlub_type_id
    ) {
      throw new AppBadRequestException(ErrorCode.CLUB_LOCATION_MISMATCH);
    }
  }

  async update(clubId: number, dto: UpdateClubDto, actorUserId?: string) {
    const current = await this.findOne(clubId);

    const updated = await this.prisma.clubs.update({
      where: { club_id: clubId },
      data: {
        ...dto,
        modified_at: new Date(),
      },
    });
    forgetReferenceData(this.prisma, 'clubs');
    await this.scopeCache.invalidateAll();

    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const key of Object.keys(dto) as (keyof UpdateClubDto)[]) {
      const prev = (current as Record<string, unknown>)[key];
      const next = dto[key] as unknown;
      if (prev !== next) {
        changes[key] = { from: prev, to: next };
      }
    }

    if (Object.keys(changes).length > 0) {
      void this.auditLogs
        .recordEvent({
          entity_type: 'club',
          entity_id: String(clubId),
          action: 'UPDATED',
          club_id: clubId,
          actor_user_id: actorUserId,
          changes,
        })
        .catch((err: unknown) =>
          this.logger.warn(`[AuditLogs] update hook error: ${String(err)}`),
        );
    }

    return updated;
  }

  async remove(clubId: number, actorUserId?: string) {
    await this.findOne(clubId);

    const result = await this.prisma.clubs.update({
      where: { club_id: clubId },
      data: { active: false, modified_at: new Date() },
    });
    forgetReferenceData(this.prisma, 'clubs');
    await this.scopeCache.invalidateAll();

    void this.auditLogs
      .recordEvent({
        entity_type: 'club',
        entity_id: String(clubId),
        action: 'DELETED',
        club_id: clubId,
        actor_user_id: actorUserId,
        summary: 'Club desactivado',
      })
      .catch((err: unknown) =>
        this.logger.warn(`[AuditLogs] remove hook error: ${String(err)}`),
      );

    return result;
  }

  async reactivate(clubId: number, actorUserId?: string) {
    const current = await this.findOne(clubId);

    const result = await this.prisma.clubs.update({
      where: { club_id: clubId },
      data: { active: true, modified_at: new Date() },
    });
    forgetReferenceData(this.prisma, 'clubs');
    await this.scopeCache.invalidateAll();

    if (current.active !== true) {
      void this.auditLogs
        .recordEvent({
          entity_type: 'club',
          entity_id: String(clubId),
          action: 'UPDATED',
          club_id: clubId,
          actor_user_id: actorUserId,
          summary: 'Club reactivado',
          changes: { active: { from: current.active, to: true } },
        })
        .catch((err: unknown) =>
          this.logger.warn(`[AuditLogs] reactivate hook error: ${String(err)}`),
        );
    }

    return result;
  }

  // ========================================
  // SECTIONS (unified club_sections)
  // ========================================

  async getSections(clubId: number, options?: { includeInactive?: boolean }) {
    await this.findOne(clubId);
    // Intentionally limited select: this endpoint is called without
    // club_sections:read permission to support the post-registration flow.
    // Only expose fields needed to identify and select a section — operational
    // details (fee, souls_target, meeting_day/time, contact info) are omitted.
    return this.prisma.club_sections.findMany({
      where: {
        main_club_id: clubId,
        ...(options?.includeInactive ? {} : { active: true }),
      },
      select: {
        club_section_id: true,
        active: true,
        club_type_id: true,
        club_types: { select: { club_type_id: true, name: true } },
      },
      orderBy: { club_section_id: 'asc' },
    });
  }

  async getSection(sectionId: number) {
    const section = await this.prisma.club_sections.findUnique({
      where: { club_section_id: sectionId },
      include: { club_types: { select: { name: true } } },
    });
    if (!section)
      throw new AppNotFoundException(ErrorCode.CLUB_SECTION_NOT_FOUND);
    return section;
  }

  async createSection(
    clubId: number,
    dto: CreateClubSectionDto,
    actorUserId?: string,
  ) {
    await this.findOne(clubId);
    const clubType = await this.prisma.club_types.findUnique({
      where: { club_type_id: dto.club_type_id },
    });
    if (!clubType || !clubType.active) {
      throw new AppBadRequestException(ErrorCode.CLUB_TYPE_NOT_FOUND);
    }
    const existing = await this.prisma.club_sections.findFirst({
      where: { main_club_id: clubId, club_type_id: dto.club_type_id },
    });
    if (existing) {
      throw new AppConflictException(ErrorCode.CLUB_SECTION_TYPE_EXISTS);
    }
    const section = await this.prisma.club_sections.create({
      data: {
        main_club_id: clubId,
        club_type_id: dto.club_type_id,
        souls_target: dto.souls_target ?? 1,
        fee: dto.fee ?? 0,
        meeting_day: (dto.meeting_day || []) as Prisma.InputJsonValue[],
        meeting_time: (dto.meeting_time || []) as Prisma.InputJsonValue[],
        active: true,
      },
      include: { club_types: { select: { name: true } } },
    });
    forgetReferenceData(this.prisma, 'clubs');
    await this.scopeCache.invalidateAll();

    void this.auditLogs
      .recordEvent({
        entity_type: 'club_section',
        entity_id: String(section.club_section_id),
        action: 'CREATED',
        club_id: clubId,
        actor_user_id: actorUserId,
        changes: { club_section_id: section.club_section_id },
        summary: `Sección creada: ${section.club_types?.name ?? String(dto.club_type_id)}`,
      })
      .catch((err: unknown) =>
        this.logger.warn(
          `[AuditLogs] createSection hook error: ${String(err)}`,
        ),
      );

    return section;
  }

  async updateSection(
    sectionId: number,
    dto: UpdateClubSectionDto,
    actorUserId?: string,
  ) {
    const tracksAudit =
      dto.active !== undefined ||
      dto.fee !== undefined ||
      dto.souls_target !== undefined;
    const current =
      dto.active === false || tracksAudit
        ? await this.prisma.club_sections.findUnique({
            where: { club_section_id: sectionId },
            include: { club_types: { select: { name: true } } },
          })
        : null;

    if (dto.active === false) {
      if (!current) {
        throw new AppNotFoundException(ErrorCode.CLUB_SECTION_NOT_FOUND);
      }
      if (isMasterGuidesClubType(current.club_types ?? {})) {
        throw new AppBadRequestException(
          ErrorCode.CLUB_SECTION_MASTER_GUIDES_REQUIRED,
        );
      }
    }

    const { meeting_day, meeting_time, ...rest } = dto;
    const updated = await this.prisma.club_sections.update({
      where: { club_section_id: sectionId },
      data: {
        ...rest,
        ...(meeting_day !== undefined && {
          meeting_day: meeting_day as Prisma.InputJsonValue[],
        }),
        ...(meeting_time !== undefined && {
          meeting_time: meeting_time as Prisma.InputJsonValue[],
        }),
        modified_at: new Date(),
      },
      include: { club_types: { select: { name: true } } },
    });
    forgetReferenceData(this.prisma, 'clubs');
    await this.scopeCache.invalidateAll();

    if (current) {
      this.recordSectionUpdateEvents(current, dto, actorUserId);
    }

    return updated;
  }

  /**
   * Domain events for a section update: one SECTION_ENABLED/SECTION_DISABLED
   * on an actual `active` flip and one SECTION_UPDATED per changed numeric
   * field (fee, souls_target). Nothing is written when no value changed.
   */
  private recordSectionUpdateEvents(
    current: {
      club_section_id: number;
      main_club_id: number | null;
      active: boolean;
      fee: number;
      souls_target: number;
      club_types?: { name: string } | null;
    },
    dto: UpdateClubSectionDto,
    actorUserId?: string,
  ): void {
    const sectionName =
      current.club_types?.name ?? String(current.club_section_id);
    const base = {
      entity_type: 'club_section',
      entity_id: String(current.club_section_id),
      club_id: current.main_club_id ?? undefined,
      actor_user_id: actorUserId,
    };
    const emit = (input: {
      action: string;
      summary: string;
      changes: Record<string, unknown>;
    }) => {
      void this.auditLogs
        .recordEvent({
          ...base,
          action: input.action,
          summary: input.summary,
          changes: {
            club_section_id: current.club_section_id,
            ...input.changes,
          },
        })
        .catch((err: unknown) =>
          this.logger.warn(
            `[AuditLogs] updateSection hook error: ${String(err)}`,
          ),
        );
    };

    if (dto.active !== undefined && current.active !== dto.active) {
      emit({
        action: dto.active ? 'SECTION_ENABLED' : 'SECTION_DISABLED',
        summary: `Sección ${dto.active ? 'habilitada' : 'deshabilitada'}: ${sectionName}`,
        changes: {},
      });
    }

    const numericFields = [
      ['fee', 'cuota', current.fee],
      ['souls_target', 'meta de almas', current.souls_target],
    ] as const;
    for (const [field, label, from] of numericFields) {
      const to = dto[field];
      if (to === undefined || to === null || from === to) continue;
      emit({
        action: 'SECTION_UPDATED',
        summary: `Sección ${sectionName}: ${label} de ${from} a ${to}`,
        changes: { field, from, to },
      });
    }
  }

  // ========================================
  // ROLE ASSIGNMENTS
  // ========================================

  /**
   * The `/clubs/:clubId/sections/:sectionId/...` routes authorize against the
   * club only, so the section in the path must be proven to belong to that
   * club before anything is read or written. A missing section and a section
   * of another club answer the same 404, so existence of other clubs'
   * sections is not leaked. Inactive sections still resolve: this checks
   * ownership, not status (same as the other section-scoped routes).
   */
  async assertSectionBelongsToClub(
    clubId: number,
    sectionId: number,
  ): Promise<{ club_type_id: number | null }> {
    const section = await findSectionReference(this.prisma, sectionId);
    if (!section || section.main_club_id !== clubId) {
      throw new AppNotFoundException(ErrorCode.CLUB_SECTION_NOT_FOUND);
    }
    // Returned so callers that also need the section type skip a re-read.
    return { club_type_id: section.club_type_id ?? null };
  }

  async getAssignableRoles(
    clubId: number,
    sectionId: number,
    userId: string,
    actorUserId: string,
  ) {
    await this.assertSectionBelongsToClub(clubId, sectionId);
    // Do not let `club_roles:read` holders probe the GM eligibility of
    // arbitrary users: the target must hold an assignment in this section,
    // unless the actor can name its first director (who comes from outside).
    const assignmentCount = await this.prisma.club_role_assignments.count({
      where: {
        user_id: userId,
        club_section_id: sectionId,
        OR: [{ status: null }, { status: { not: 'deleted' } }],
      },
    });
    if (
      assignmentCount === 0 &&
      !(await this.canSucceedSectionDirector(actorUserId, sectionId))
    ) {
      throw new AppNotFoundException(ErrorCode.GUARD_ASSIGNMENT_NOT_FOUND);
    }
    return this.roleEligibility.listAssignableRoles({
      userId,
      clubSectionId: sectionId,
    });
  }

  /**
   * Guía Mayor eligibility plus the qualifying GM enrollment's class for the
   * users matching `usersWhere`, as one chain that callers can run in
   * parallel with their own queries.
   */
  private async loadGuideMajorForUsers(usersWhere: Prisma.usersWhereInput) {
    const eligibilityByUserId =
      await this.roleEligibility.evaluateUsersMatching(usersWhere);
    const enrollmentIds = [...eligibilityByUserId.values()]
      .map((eligibility) => eligibility.enrollmentId)
      .filter((id): id is number => id !== null);
    const enrollments =
      enrollmentIds.length > 0
        ? await this.prisma.enrollments.findMany({
            where: { enrollment_id: { in: enrollmentIds } },
            select: {
              user_id: true,
              enrollment_id: true,
              class_id: true,
              investiture_status: true,
              active: true,
              classes: { select: { class_id: true, name: true } },
            },
          })
        : [];
    const classByUserId = new Map(
      enrollments.map((enrollment) => [
        enrollment.user_id,
        {
          enrollment_id: enrollment.enrollment_id,
          class_id: enrollment.class_id,
          name: enrollment.classes?.name ?? 'Guía Mayor',
          investiture_status: enrollment.investiture_status,
          active: enrollment.active,
        },
      ]),
    );
    return { eligibilityByUserId, classByUserId };
  }

  /**
   * @param knownSection - The section's type when the caller already read it
   *   (e.g. from `assertSectionBelongsToClub`), to skip a second lookup.
   */
  async getMembers(
    sectionId: number,
    knownSection?: { club_type_id: number | null },
  ) {
    const [section, currentYear] = await Promise.all([
      knownSection ??
        this.prisma.club_sections.findUnique({
          where: { club_section_id: sectionId },
          select: { club_type_id: true },
        }),
      this.ecclesiasticalYear.getCurrentYear().catch((err: unknown) => {
        if (
          err instanceof AppNotFoundException &&
          err.code === ErrorCode.CLASS_ACTIVE_YEAR_NOT_FOUND
        ) {
          return null;
        }
        throw err;
      }),
    ]);

    if (!currentYear) {
      return [];
    }

    const activeYear = { year_id: currentYear.year_id };
    const sectionMembershipWhere = {
      club_section_id: sectionId,
      active: true,
      status: 'active',
      ecclesiastical_year_id: activeYear.year_id,
      // Frozen and purged dependents are not members anymore (the purge ends
      // their assignments later); adults and teens have no profile and stay.
      users: { OR: [{ dependent_profile: { is: null } }, VISIBLE_DEPENDENT] },
    };
    // Users holding a current assignment in this section. The current class
    // and the Guía Mayor eligibility are loaded through this relation filter
    // so they run in parallel with the members query instead of after it:
    // nesting them under `users` cost one sequential round trip per level.
    const sectionMemberUsersWhere = {
      club_role_assignments: { some: sectionMembershipWhere },
    };

    const [members, currentEnrollments, guideMajor] = await Promise.all([
      this.prisma.club_role_assignments.findMany({
        where: sectionMembershipWhere,
        include: {
          users: {
            select: {
              user_id: true,
              name: true,
              paternal_last_name: true,
              maternal_last_name: true,
              user_image: true,
              // So a role title agrees with the person: Secretaria, Tesorera.
              gender: true,
              // Read only to compute `age`; the date itself is not returned.
              birthday: true,
            },
          },
          roles: {
            select: {
              role_id: true,
              role_name: true,
              role_category: true,
            },
          },
        },
        orderBy: { start_date: 'desc' },
      }),
      section?.club_type_id
        ? this.prisma.enrollments.findMany({
            where: {
              users: sectionMemberUsersWhere,
              ecclesiastical_year_id: activeYear.year_id,
              active: true,
              record_kind: 'OPERATIONAL' as const,
              classes: {
                club_type_id: section.club_type_id,
              },
            },
            orderBy: { enrollment_date: 'desc' as const },
            select: {
              user_id: true,
              enrollment_id: true,
              class_id: true,
              ecclesiastical_year_id: true,
              investiture_status: true,
              classes: {
                select: {
                  class_id: true,
                  name: true,
                  club_type_id: true,
                },
              },
            },
          })
        : Promise.resolve([]),
      this.loadGuideMajorForUsers(sectionMemberUsersWhere),
    ]);

    // Majority release (Phase 4): read-only badge for people released at
    // majority who still have to accept the fresh terms. A separate read of
    // dependent_profiles (dates only, no PII): the member query itself is not
    // touched. Frozen people are already out of the list (VISIBLE_DEPENDENT).
    const releaseRows =
      members.length === 0
        ? []
        : await this.prisma.dependent_profiles.findMany({
            where: {
              user_id: { in: members.map((member) => member.user_id) },
              released_at: { not: null },
              release_completed_at: null,
              frozen_at: null,
              purged_at: null,
            },
            select: { user_id: true, release_deadline_at: true },
          });
    const releaseByUserId = new Map(
      releaseRows.map((row) => [row.user_id, row]),
    );

    // Newest enrollment per user (rows arrive newest first).
    const currentEnrollmentByUserId = new Map<
      string,
      (typeof currentEnrollments)[number]
    >();
    for (const enrollment of currentEnrollments) {
      if (!currentEnrollmentByUserId.has(enrollment.user_id)) {
        currentEnrollmentByUserId.set(enrollment.user_id, enrollment);
      }
    }
    const {
      eligibilityByUserId: guideMajorEligibilityByUserId,
      classByUserId: guideMajorClassByUserId,
    } = guideMajor;

    // Every service role each person holds here (one list row per assignment),
    // so no second role stays hidden behind the one a client shows.
    const clubRolesByUserId = new Map<
      string,
      Array<{ assignment_id: string; role_name: string }>
    >();
    for (const member of members) {
      const roleName = member.roles?.role_name;
      if (!roleName || roleName === ClubRole.MEMBER) continue;
      const roles = clubRolesByUserId.get(member.user_id) ?? [];
      roles.push({
        assignment_id: member.assignment_id,
        role_name: roleName,
      });
      clubRolesByUserId.set(member.user_id, roles);
    }

    return Promise.all(
      members.map(async (member) => {
        const user = member.users;
        const currentEnrollment =
          currentEnrollmentByUserId.get(member.user_id) ?? null;
        const currentClass = currentEnrollment?.classes
          ? {
              id: currentEnrollment.classes.class_id,
              class_id: currentEnrollment.classes.class_id,
              name: currentEnrollment.classes.name,
              club_type_id: currentEnrollment.classes.club_type_id,
              enrollment_id: currentEnrollment.enrollment_id,
              ecclesiastical_year_id: currentEnrollment.ecclesiastical_year_id,
              investiture_status: currentEnrollment.investiture_status,
            }
          : null;
        const guideMajorEligibility = guideMajorEligibilityByUserId.get(
          member.user_id,
        );
        const guideMajorEligible = guideMajorEligibility?.eligible ?? false;
        const guideMajorBasis = guideMajorEligibility?.basis ?? null;
        const guideMajorClass = guideMajorEligible
          ? (guideMajorClassByUserId.get(member.user_id) ?? null)
          : null;
        const { birthday, ...userFields } = user ?? { birthday: null };
        // Age in whole years, not the birth date: the list shows "15 años".
        const age = birthday ? ageToday(birthday, DEFAULT_AGE_TIMEZONE) : null;
        const releaseProfile = releaseByUserId.get(member.user_id);
        // A released adult who still has to accept the fresh terms stays in the
        // list as an ordinary adult; the director only sees that it is pending.
        // Frozen people are filtered out above and never reach this point.
        const releasePending = releaseProfile !== undefined;
        const resolvedUserImage =
          typeof userFields.user_image === 'string'
            ? await this.resolvePrivateProfileUrl(userFields.user_image)
            : userFields.user_image;

        return {
          ...member,
          club_roles: clubRolesByUserId.get(member.user_id) ?? [],
          age,
          // Read-only badge for the roles that already see the member list.
          release_status: releasePending ? ('pending' as const) : null,
          release_deadline_at: releaseProfile?.release_deadline_at ?? null,
          is_enrolled: member.active,
          guide_major_eligible: guideMajorEligible,
          guide_major_basis: guideMajorBasis,
          class_counselor_eligible: guideMajorEligible,
          guide_major_class: guideMajorClass,
          current_class: currentClass,
          current_class_id: currentClass?.class_id ?? null,
          current_class_name: currentClass?.name ?? null,
          enrollment_id: currentClass?.enrollment_id ?? null,
          users: member.users
            ? {
                ...userFields,
                age,
                user_image: resolvedUserImage,
                guide_major_eligible: guideMajorEligible,
                guide_major_basis: guideMajorBasis,
                class_counselor_eligible: guideMajorEligible,
                guide_major_class: guideMajorClass,
                current_class: currentClass,
              }
            : member.users,
        };
      }),
    );
  }

  async assignRole(dto: AssignRoleDto, actorUserId: string) {
    if (!dto.club_section_id) {
      throw new AppBadRequestException(ErrorCode.CLUB_SECTION_ID_REQUIRED);
    }

    const roleId = await this.resolveRoleId(dto);
    const targetRoleName = await this.resolveRoleName(roleId);
    await this.sectionRoleMutation.assertCanMutate({
      actorUserId,
      clubSectionId: dto.club_section_id,
      targetRoleName,
      targetUserId: dto.user_id,
      mutation: 'assign',
    });
    const auditContext = await this.resolveRoleAuditContext(
      dto.club_section_id,
    );
    const startDate = dto.start_date ?? auditContext.today;
    this.assertValidRoleDateRange(startDate, dto.end_date);
    const ecclesiasticalYearId =
      dto.ecclesiastical_year_id ??
      (await this.getActiveEcclesiasticalYearId());
    await this.assertDirectorAssignmentIsCurrentYear(
      roleId,
      ecclesiasticalYearId,
    );
    await this.validateRoleSlot(
      dto.club_section_id,
      roleId,
      startDate,
      ecclesiasticalYearId,
      dto.end_date,
      undefined,
      'active',
    );

    const assignment = {
      user_id: dto.user_id,
      role_id: roleId,
      ecclesiastical_year_id: ecclesiasticalYearId,
      start_date: startDate,
      end_date: dto.end_date,
      active: true,
      status: 'active',
      club_section_id: dto.club_section_id,
    };

    const created = await this.prisma.$transaction(async (tx) => {
      await this.roleEligibility.assertAssignment({
        userId: dto.user_id,
        roleName: targetRoleName,
        clubSectionId: dto.club_section_id as number,
        db: tx,
      });
      // D1 / D4: a service role in AV/CQ needs an active or pending GM
      // `member` row this year, and nobody holds two service roles in a section.
      await assertServiceRoleAssignable(tx, {
        userId: dto.user_id,
        roleName: targetRoleName,
        clubSectionId: dto.club_section_id as number,
        assignmentYearId: ecclesiasticalYearId,
        currentYearId: await this.getActiveEcclesiasticalYearId(),
      });
      // D5: an enforced counselor «constancia» requirement (BLOCK and in force).
      await this.roleRequirements.assertMet(tx, {
        userId: dto.user_id,
        roleName: targetRoleName,
        clubSectionId: dto.club_section_id as number,
      });
      // A dependent needs verified guardian consent before any active role.
      await assertAssignmentActivationAllowed(tx, dto.user_id);
      const created = await tx.club_role_assignments.create({
        data: assignment,
        include: {
          users: { select: { name: true, paternal_last_name: true } },
          roles: { select: { role_name: true } },
        },
      });
      if (targetRoleName === ClubRole.DIRECTOR) {
        await this.closeClubSelection(tx, dto.user_id);
      }
      const fullName = [created.users?.name, created.users?.paternal_last_name]
        .filter(Boolean)
        .join(' ');
      await this.criticalAudit.write(
        tx,
        this.buildRoleAuditEvent({
          action: 'CLUB_ROLE_ASSIGNED',
          actorUserId,
          assignmentId: created.assignment_id,
          targetUserId: created.user_id,
          clubSectionId: dto.club_section_id as number,
          context: auditContext,
          before: {},
          after: this.roleAuditSnapshot(created),
          summary: `Asignado ${created.roles.role_name}: ${fullName || created.user_id}`,
        }),
      );
      return created;
    });

    await this.authorizationContext.invalidateUserAuthorizationCache(
      dto.user_id,
    );

    this.emitRealtimeInvalidation(
      dto.club_section_id,
      created.assignment_id,
      'CREATED',
      dto.user_id,
    );

    return created;
  }

  async updateRoleAssignment(
    assignmentId: string,
    dto: UpdateRoleAssignmentDto,
    actorUserId: string,
  ) {
    const existing = await this.prisma.club_role_assignments.findUnique({
      where: { assignment_id: assignmentId },
      select: {
        assignment_id: true,
        user_id: true,
        role_id: true,
        club_section_id: true,
        active: true,
        status: true,
        start_date: true,
        end_date: true,
        expires_at: true,
        ecclesiastical_year_id: true,
        roles: { select: { role_name: true } },
        users: { select: { name: true, paternal_last_name: true } },
      },
    });

    if (!existing) {
      throw new AppNotFoundException(ErrorCode.GUARD_ASSIGNMENT_NOT_FOUND);
    }

    this.assertNotDesignatedStatus(dto.status);
    if (existing.status === 'designated') {
      throw new AppConflictException(
        ErrorCode.CLUB_DIRECTOR_DESIGNATED_UNRECONCILED,
      );
    }

    const updateData: Record<string, unknown> = {
      modified_at: new Date(),
    };

    const startDate = dto.start_date ?? existing.start_date;
    const endDate =
      dto.end_date === undefined ? existing.end_date : dto.end_date;
    this.assertValidRoleDateRange(startDate, endDate);
    const targetRoleId =
      dto.role_id || dto.role
        ? await this.resolveRoleId(dto)
        : existing.role_id;
    // Authority is checked against the current role and, when the PATCH
    // changes the role, against the new one too (no promoting via update).
    const mutationRoleNames = new Set([existing.roles.role_name]);
    if (targetRoleId !== existing.role_id) {
      mutationRoleNames.add(await this.resolveRoleName(targetRoleId));
    }
    for (const targetRoleName of mutationRoleNames) {
      await this.sectionRoleMutation.assertCanMutate({
        actorUserId,
        clubSectionId: existing.club_section_id ?? 0,
        targetRoleName,
        targetUserId: existing.user_id,
        mutation: 'update',
      });
    }
    const auditContext = await this.resolveRoleAuditContext(
      existing.club_section_id,
    );
    const slotYear =
      dto.ecclesiastical_year_id ?? existing.ecclesiastical_year_id;
    if (
      dto.ecclesiastical_year_id !== undefined ||
      dto.role_id !== undefined ||
      dto.role !== undefined
    ) {
      await this.assertDirectorAssignmentIsCurrentYear(targetRoleId, slotYear);
    }
    if (
      existing.active &&
      existing.club_section_id != null &&
      (targetRoleId !== existing.role_id ||
        dto.start_date ||
        dto.end_date !== undefined ||
        dto.status !== undefined ||
        dto.ecclesiastical_year_id !== undefined)
    ) {
      await this.validateRoleSlot(
        existing.club_section_id,
        targetRoleId,
        startDate,
        slotYear,
        endDate,
        existing.assignment_id,
        dto.status ?? existing.status,
      );
    }
    if (targetRoleId !== existing.role_id) updateData.role_id = targetRoleId;

    if (dto.ecclesiastical_year_id !== undefined) {
      updateData.ecclesiastical_year_id = dto.ecclesiastical_year_id;
    }

    if (dto.start_date !== undefined) {
      updateData.start_date = dto.start_date;
    }

    if (dto.end_date !== undefined) {
      updateData.end_date = dto.end_date;
    }

    if (dto.status !== undefined) {
      updateData.status = dto.status;
    }

    const resultingStatus = dto.status ?? existing.status;
    const becomesActive =
      resultingStatus === 'active' &&
      (targetRoleId !== existing.role_id || existing.status !== 'active');
    const eligibilityRoleName =
      becomesActive && existing.club_section_id != null
        ? await this.resolveRoleName(targetRoleId)
        : null;

    const updated = await this.prisma.$transaction(async (tx) => {
      if (eligibilityRoleName !== null && existing.club_section_id != null) {
        await this.roleEligibility.assertAssignment({
          userId: existing.user_id,
          roleName: eligibilityRoleName,
          clubSectionId: existing.club_section_id,
          db: tx,
        });
      }
      if (eligibilityRoleName !== null && existing.club_section_id != null) {
        // D1 / D4 / D5, same rules as the POST: a PATCH that changes the role
        // or reactivates the assignment must not bypass them. The row being
        // edited is excluded from the duplicate check.
        await assertServiceRoleAssignable(tx, {
          userId: existing.user_id,
          roleName: eligibilityRoleName,
          clubSectionId: existing.club_section_id,
          assignmentYearId: slotYear,
          currentYearId: await this.getActiveEcclesiasticalYearId(),
          excludeAssignmentId: existing.assignment_id,
        });
        await this.roleRequirements.assertMet(tx, {
          userId: existing.user_id,
          roleName: eligibilityRoleName,
          clubSectionId: existing.club_section_id,
        });
      }
      if (becomesActive || dto.status === 'active') {
        // e.g. PATCH {status:'active'} on a dependent's pending request.
        // `existing` was read outside this transaction: the row may have gone
        // back to pending since, so a PATCH that WRITES status 'active' is
        // gated whatever the stale read says (verify 2c-r2 S-N2).
        await assertAssignmentActivationAllowed(tx, existing.user_id);
      }
      // activation-gate: existing.user_id
      // activation-gate-when: only a PATCH that writes status 'active' (or changes the role of an active row) activates; every other PATCH, e.g. ending a role, must not need consent
      const row = await tx.club_role_assignments.update({
        where: { assignment_id: assignmentId },
        data: updateData,
        select: {
          assignment_id: true,
          user_id: true,
          club_section_id: true,
          active: true,
          status: true,
          start_date: true,
          end_date: true,
          expires_at: true,
          ecclesiastical_year_id: true,
          roles: { select: { role_name: true } },
        },
      });
      await this.criticalAudit.write(
        tx,
        this.buildRoleAuditEvent({
          action: 'CLUB_ROLE_UPDATED',
          actorUserId,
          assignmentId: row.assignment_id,
          targetUserId: row.user_id,
          clubSectionId: row.club_section_id,
          context: auditContext,
          before: this.roleAuditSnapshot(existing),
          after: this.roleAuditSnapshot(row),
          summary: `Actualizado ${row.roles.role_name}: ${this.fullName(existing.users) || row.user_id}`,
        }),
      );
      return {
        assignment_id: row.assignment_id,
        user_id: row.user_id,
        club_section_id: row.club_section_id,
      };
    });

    await this.authorizationContext.invalidateUserAuthorizationCache(
      updated.user_id,
    );

    this.emitRealtimeInvalidation(
      updated.club_section_id,
      updated.assignment_id,
      'UPDATED',
    );

    return updated;
  }

  async removeRoleAssignment(assignmentId: string, actorUserId: string) {
    const existing = await this.prisma.club_role_assignments.findUnique({
      where: { assignment_id: assignmentId },
      select: {
        assignment_id: true,
        user_id: true,
        club_section_id: true,
        active: true,
        status: true,
        start_date: true,
        end_date: true,
        expires_at: true,
        ecclesiastical_year_id: true,
        roles: { select: { role_name: true } },
        users: { select: { name: true, paternal_last_name: true } },
      },
    });
    if (!existing) {
      throw new AppNotFoundException(ErrorCode.GUARD_ASSIGNMENT_NOT_FOUND);
    }
    await this.sectionRoleMutation.assertCanMutate({
      actorUserId,
      clubSectionId: existing.club_section_id ?? 0,
      targetRoleName: existing.roles.role_name,
      targetUserId: existing.user_id,
      mutation: 'revoke',
    });
    const auditContext = await this.resolveRoleAuditContext(
      existing.club_section_id,
    );

    const removed = await this.prisma.$transaction(async (tx) => {
      const row = await tx.club_role_assignments.update({
        where: { assignment_id: assignmentId },
        data: {
          active: false,
          status: 'ended',
          end_date: auditContext.today,
          modified_at: new Date(),
        },
        select: {
          assignment_id: true,
          user_id: true,
          club_section_id: true,
          active: true,
          status: true,
          start_date: true,
          end_date: true,
          expires_at: true,
          ecclesiastical_year_id: true,
          roles: { select: { role_name: true } },
        },
      });
      await this.criticalAudit.write(
        tx,
        this.buildRoleAuditEvent({
          action: 'CLUB_ROLE_REVOKED',
          actorUserId,
          assignmentId: row.assignment_id,
          targetUserId: row.user_id,
          clubSectionId: row.club_section_id,
          context: auditContext,
          before: this.roleAuditSnapshot(existing),
          after: this.roleAuditSnapshot(row),
          summary: `Revocado ${row.roles.role_name}: ${this.fullName(existing.users) || row.user_id}`,
        }),
      );
      return {
        assignment_id: row.assignment_id,
        user_id: row.user_id,
        club_section_id: row.club_section_id,
      };
    });

    await this.authorizationContext.invalidateUserAuthorizationCache(
      removed.user_id,
    );

    this.emitRealtimeInvalidation(
      removed.club_section_id,
      removed.assignment_id,
      'DELETED',
    );

    return removed;
  }

  async succeedSectionDirector(
    sectionId: number,
    actorUserId: string,
    dto: DirectorSuccessionDto,
  ): Promise<{
    ended_assignment_id: string;
    new_assignment_id: string;
  }> {
    const section = await this.prisma.club_sections.findUnique({
      where: { club_section_id: sectionId },
      select: { main_club_id: true },
    });
    if (!section || section.main_club_id == null) {
      throw new AppNotFoundException(ErrorCode.CLUB_SECTION_NOT_FOUND);
    }
    await this.sectionRoleMutation.assertCanMutate({
      actorUserId,
      clubSectionId: sectionId,
      targetRoleName: ClubRole.DIRECTOR,
      targetUserId: dto.successor_user_id,
      mutation: 'update',
    });

    const directorRole = await this.prisma.roles.findFirst({
      where: {
        role_name: ClubRole.DIRECTOR,
        role_category: 'CLUB',
        active: true,
      },
      select: { role_id: true },
    });

    if (!directorRole) {
      throw new AppNotFoundException(ErrorCode.CLUB_ROLE_NOT_FOUND);
    }

    const auditContext = await this.resolveRoleAuditContext(sectionId);
    const startDate = dto.start_date ?? auditContext.today;

    const result = await this.prisma.$transaction(async (tx) => {
      const current = await tx.club_role_assignments.findUnique({
        where: { assignment_id: dto.current_assignment_id },
        select: {
          assignment_id: true,
          user_id: true,
          club_section_id: true,
          role_id: true,
          active: true,
          status: true,
          start_date: true,
          end_date: true,
          expires_at: true,
          ecclesiastical_year_id: true,
          roles: { select: { role_name: true } },
        },
      });

      if (
        !current ||
        current.club_section_id !== sectionId ||
        !current.active ||
        current.roles.role_name.toLowerCase() !== ClubRole.DIRECTOR
      ) {
        throw new AppNotFoundException(ErrorCode.GUARD_ASSIGNMENT_NOT_FOUND);
      }

      const currentYear = await this.ecclesiasticalYear.getCurrentYear();
      if (
        current.ecclesiastical_year_id !== currentYear.year_id ||
        dto.ecclesiastical_year_id !== currentYear.year_id
      ) {
        throw new AppBadRequestException(
          ErrorCode.CLUB_DIRECTOR_DESIGNATION_YEAR_INVALID,
        );
      }

      await this.roleEligibility.assertAssignment({
        userId: dto.successor_user_id,
        roleName: ClubRole.DIRECTOR,
        clubSectionId: sectionId,
        db: tx,
      });
      // Checked before the outgoing director is ended: nothing is written.
      await assertAssignmentActivationAllowed(tx, dto.successor_user_id);
      await this.roleRequirements.assertMet(tx, {
        userId: dto.successor_user_id,
        roleName: ClubRole.DIRECTOR,
        clubSectionId: sectionId,
      });

      const ended = await tx.club_role_assignments.update({
        where: { assignment_id: dto.current_assignment_id },
        data: {
          active: false,
          status: 'ended',
          end_date: startDate,
          modified_at: new Date(),
        },
        select: {
          assignment_id: true,
          user_id: true,
          club_section_id: true,
        },
      });

      const existingActiveDirectorCount = await tx.club_role_assignments.count({
        where: {
          club_section_id: sectionId,
          role_id: directorRole.role_id,
          active: true,
          status: 'active',
          ecclesiastical_year_id: current.ecclesiastical_year_id,
          assignment_id: { not: dto.current_assignment_id },
        },
      });

      if (existingActiveDirectorCount > 0) {
        throw new AppConflictException(ErrorCode.CLUB_ROLE_SLOT_LIMIT_REACHED);
      }

      const created = await tx.club_role_assignments.create({
        data: {
          user_id: dto.successor_user_id,
          role_id: directorRole.role_id,
          ecclesiastical_year_id: dto.ecclesiastical_year_id,
          start_date: startDate,
          active: true,
          status: 'active',
          club_section_id: sectionId,
        },
        select: {
          assignment_id: true,
          user_id: true,
          club_section_id: true,
          active: true,
          status: true,
          start_date: true,
          end_date: true,
          expires_at: true,
          ecclesiastical_year_id: true,
          roles: { select: { role_name: true } },
        },
      });

      await this.criticalAudit.write(
        tx,
        this.buildRoleAuditEvent({
          action: 'DIRECTOR_SUCCEEDED',
          actorUserId,
          assignmentId: created.assignment_id,
          targetUserId: created.user_id,
          clubSectionId: sectionId,
          context: auditContext,
          before: this.roleAuditSnapshot(current),
          after: this.roleAuditSnapshot(created),
          summary: `Sucesión de director en la sección ${sectionId}: ${current.user_id} -> ${created.user_id}`,
        }),
      );

      return { ended, created };
    });

    await Promise.all([
      this.authorizationContext.invalidateUserAuthorizationCache(
        result.ended.user_id,
      ),
      this.authorizationContext.invalidateUserAuthorizationCache(
        result.created.user_id,
      ),
    ]);

    this.emitRealtimeInvalidation(
      sectionId,
      result.ended.assignment_id,
      'DELETED',
      actorUserId,
    );
    this.emitRealtimeInvalidation(
      sectionId,
      result.created.assignment_id,
      'CREATED',
      actorUserId,
    );

    return {
      ended_assignment_id: result.ended.assignment_id,
      new_assignment_id: result.created.assignment_id,
    };
  }

  async assignInitialSectionDirector(
    sectionId: number,
    actorUserId: string,
    dto: DirectorInitialAssignmentDto,
  ): Promise<{ assignment_id: string }> {
    await this.assertCanSucceedSectionDirector(actorUserId, sectionId);
    await this.sectionRoleMutation.assertCanMutate({
      actorUserId,
      clubSectionId: sectionId,
      targetRoleName: ClubRole.DIRECTOR,
      targetUserId: dto.user_id,
      mutation: 'assign',
    });

    const directorRole = await this.prisma.roles.findFirst({
      where: {
        role_name: ClubRole.DIRECTOR,
        role_category: 'CLUB',
        active: true,
      },
      select: { role_id: true },
    });

    if (!directorRole) {
      throw new AppNotFoundException(ErrorCode.CLUB_ROLE_NOT_FOUND);
    }

    const currentYear = await this.ecclesiasticalYear.getCurrentYear();
    if (dto.ecclesiastical_year_id !== currentYear.year_id) {
      throw new AppBadRequestException(
        ErrorCode.CLUB_DIRECTOR_DESIGNATION_YEAR_INVALID,
      );
    }

    const auditContext = await this.resolveRoleAuditContext(sectionId);
    const startDate = dto.start_date ?? auditContext.today;

    const created = await this.prisma.$transaction(async (tx) => {
      await this.roleEligibility.assertAssignment({
        userId: dto.user_id,
        roleName: ClubRole.DIRECTOR,
        clubSectionId: sectionId,
        db: tx,
      });

      const existingActiveDirectorCount = await tx.club_role_assignments.count({
        where: {
          club_section_id: sectionId,
          role_id: directorRole.role_id,
          active: true,
          status: 'active',
          ecclesiastical_year_id: dto.ecclesiastical_year_id,
        },
      });

      if (existingActiveDirectorCount > 0) {
        throw new AppConflictException(ErrorCode.CLUB_ROLE_SLOT_LIMIT_REACHED);
      }

      await assertAssignmentActivationAllowed(tx, dto.user_id);
      await this.roleRequirements.assertMet(tx, {
        userId: dto.user_id,
        roleName: ClubRole.DIRECTOR,
        clubSectionId: sectionId,
      });
      const created = await tx.club_role_assignments.create({
        data: {
          user_id: dto.user_id,
          role_id: directorRole.role_id,
          ecclesiastical_year_id: dto.ecclesiastical_year_id,
          start_date: startDate,
          active: true,
          status: 'active',
          club_section_id: sectionId,
        },
        include: {
          users: { select: { name: true, paternal_last_name: true } },
          roles: { select: { role_name: true } },
        },
      });
      await this.closeClubSelection(tx, dto.user_id);
      await this.criticalAudit.write(
        tx,
        this.buildRoleAuditEvent({
          action: 'CLUB_ROLE_ASSIGNED',
          actorUserId,
          assignmentId: created.assignment_id,
          targetUserId: created.user_id,
          clubSectionId: sectionId,
          context: auditContext,
          before: {},
          after: this.roleAuditSnapshot(created),
          summary: `Asignado ${created.roles.role_name}: ${this.fullName(created.users) || created.user_id}`,
        }),
      );
      return created;
    });

    await this.authorizationContext.invalidateUserAuthorizationCache(
      created.user_id,
    );

    this.emitRealtimeInvalidation(
      sectionId,
      created.assignment_id,
      'CREATED',
      actorUserId,
    );

    return { assignment_id: created.assignment_id };
  }

  // ========================================
  // AGGREGATIONS
  // ========================================

  /**
   * GET /clubs/:clubId/leadership
   *
   * Returns active role assignments for all sections of a club, grouped by role.
   * Filtering is by role_name (lowercase) since role_category only has GLOBAL|CLUB.
   * Director roles: 'director'
   * Deputy roles: 'deputy-director'
   * Secretary roles: 'secretary', 'secretary-treasurer'
   * Others: all remaining CLUB-category assignments
   */
  async getClubLeadership(clubId: number, sectionIds?: number[]) {
    // Resolve the current ecclesiastical year so we only return operational
    // (current-year, status='active') assignments.  Designated directors have
    // status='designated' and must be excluded here so that a single
    // operational director is visible per section.
    let currentYear: { year_id: number };
    try {
      currentYear = await this.ecclesiasticalYear.getCurrentYear();
    } catch {
      // No active ecclesiastical year — return empty leadership so the page
      // still loads rather than throwing a 404.
      return {
        status: 'ok',
        data: { director: null, deputies: [], secretaries: [], others: [] },
      };
    }

    const assignments = await this.prisma.club_role_assignments.findMany({
      where: {
        active: true,
        status: 'active',
        ecclesiastical_year_id: currentYear.year_id,
        club_sections: {
          main_club_id: clubId,
        },
        ...(sectionIds ? { club_section_id: { in: sectionIds } } : {}),
      },
      include: {
        users: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
            maternal_last_name: true,
            user_image: true,
            email: true,
          },
        },
        roles: {
          select: {
            role_name: true,
            role_category: true,
          },
        },
        club_sections: {
          select: {
            club_types: { select: { name: true } },
          },
        },
      },
      orderBy: { start_date: 'asc' },
    });

    // Resolve profile image URLs in parallel
    const resolved = await Promise.all(
      assignments.map(async (a) => ({
        assignment_id: a.assignment_id,
        user_id: a.user_id,
        name: a.users?.name ?? null,
        paternal_last_name: a.users?.paternal_last_name ?? null,
        maternal_last_name: a.users?.maternal_last_name ?? null,
        user_image: await this.resolvePrivateProfileUrl(a.users?.user_image),
        email: a.users?.email ?? null,
        role_name: a.roles.role_name,
        section_name: clubTypeSectionName(a.club_sections?.club_types?.name),
        start_date: a.start_date,
      })),
    );

    const directors = resolved.filter(
      (r) => r.role_name.toLowerCase() === ClubRole.DIRECTOR,
    );
    const deputies = resolved.filter(
      (r) => r.role_name.toLowerCase() === ClubRole.DEPUTY_DIRECTOR,
    );
    const secretaries = resolved.filter((r) =>
      ([ClubRole.SECRETARY, ClubRole.SECRETARY_TREASURER] as string[]).includes(
        r.role_name.toLowerCase(),
      ),
    );
    const others = resolved.filter(
      (r) =>
        !(
          [
            ClubRole.DIRECTOR,
            ClubRole.DEPUTY_DIRECTOR,
            ClubRole.SECRETARY,
            ClubRole.SECRETARY_TREASURER,
          ] as string[]
        ).includes(r.role_name.toLowerCase()),
    );

    return {
      status: 'ok',
      data: {
        director: directors[0] ?? null,
        deputies,
        secretaries,
        others,
      },
    };
  }

  /**
   * GET /clubs/:clubId/overview
   *
   * Returns aggregated data for the club detail dashboard.
   *
   * --- Score formula (documented) ---
   * Components:
   *   A) attendance_avg   — avg(weekly_records.attendance) across all members,
   *                         last 52 weeks. weekly_records.attendance is an integer
   *                         (treat as 0-100 scale per weekly scoring system).
   *                         Weight: 50% when attendance data available, else 0%.
   *   B) active_sections  — (count active sections / total sections) * 100.
   *                         Weight: 30% always (adjusted to 50% if no attendance).
   *   C) capacity         — (active_members / souls_target_sum) * 100, capped at 100.
   *                         Weight: 20% always (adjusted to 50% if no attendance).
   *
   * When attendance data is unavailable:
   *   score = B*0.60 + C*0.40
   *
   * Grade thresholds: A>=90, B+>=80, B>=70, C+>=60, C>=50, D>=40, F<40
   *
   * --- Data sources ---
   * - attendance:        weekly_records joined via unit_members → units → club_sections
   * - upcoming_events:   activities.activity_date >= today, club_section.main_club_id = clubId
   * - pending_requests:  role_assignment_requests.status='pending' on sections of the club
   * - active_members:    unit_members.active=true via units → club_sections
   */
  async getClubOverview(clubId: number) {
    const now = new Date();

    // 1. Fetch all section IDs for this club (needed for multiple sub-queries)
    const sections = await this.prisma.club_sections.findMany({
      where: { main_club_id: clubId },
      select: {
        club_section_id: true,
        active: true,
        souls_target: true,
      },
    });

    const sectionIds = sections.map((s) => s.club_section_id);

    // 2. Parallel fetch: upcoming events, pending requests, active members, attendance
    const [upcomingRaw, pendingCount, activeMembersCount, weeklyRaw] =
      await Promise.all([
        // Upcoming activities for any section of this club
        sectionIds.length > 0
          ? this.prisma.activities.findMany({
              where: {
                club_section_id: { in: sectionIds },
                activity_date: { gte: businessToday(now) },
                active: true,
              },
              include: {
                club_sections: {
                  select: { club_types: { select: { name: true } } },
                },
                activity_types: { select: { code: true } },
              },
              orderBy: { activity_date: 'asc' },
              take: 5,
            })
          : Promise.resolve([]),

        // Pending role assignment requests across club sections
        sectionIds.length > 0
          ? this.prisma.role_assignment_requests.count({
              where: {
                club_section_id: { in: sectionIds },
                status: 'pending',
              },
            })
          : Promise.resolve(0),

        // Active unit members across all units of club sections
        sectionIds.length > 0
          ? this.prisma.unit_members.count({
              where: {
                active: true,
                units: {
                  club_section_id: { in: sectionIds },
                },
              },
            })
          : Promise.resolve(0),

        // Weekly attendance records for members in this club (last 52 weeks)
        // Path: weekly_records → unit_members (user_id match) → units → club_sections
        // Prisma does not allow a direct filter through this path, so use raw groupBy
        // on user_ids that belong to the club.
        sectionIds.length > 0
          ? this.prisma.unit_members
              .findMany({
                where: {
                  active: true,
                  units: { club_section_id: { in: sectionIds } },
                },
                select: { user_id: true },
                distinct: ['user_id'],
              })
              .then((members) => {
                if (members.length === 0) return [];
                const userIds = members.map((m) => m.user_id);
                const oneYearAgo = new Date(now);
                oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);
                const currentWeek = this.getISOWeek(now);
                const currentYear = now.getFullYear();
                // Determine start week/year (52 weeks back)
                const startYear =
                  currentWeek <= 52 ? currentYear - 1 : currentYear;
                return this.prisma.weekly_records.findMany({
                  where: {
                    user_id: { in: userIds },
                    active: true,
                    OR: [{ year: currentYear }, { year: startYear }],
                  },
                  select: {
                    year: true,
                    week: true,
                    attendance: true,
                  },
                  orderBy: [{ year: 'asc' }, { week: 'asc' }],
                });
              })
          : Promise.resolve([]),
      ]);

    // 3. Build attendance series (group by year+week, average across members)
    let attendanceSeries: Array<{
      year: number;
      week: number;
      avg_pct: number;
    }> | null = null;
    let attendanceAverage: number | null = null;

    if (Array.isArray(weeklyRaw) && weeklyRaw.length > 0) {
      const grouped = new Map<string, number[]>();
      for (const r of weeklyRaw) {
        const key = `${r.year}-${r.week}`;
        if (!grouped.has(key)) grouped.set(key, []);
        grouped.get(key)!.push(r.attendance);
      }
      attendanceSeries = Array.from(grouped.entries()).map(([key, vals]) => {
        const [year, week] = key.split('-').map(Number);
        const avg = vals.reduce((s, v) => s + v, 0) / vals.length;
        return { year, week, avg_pct: Math.round(avg * 10) / 10 };
      });
      const allAvg =
        attendanceSeries.reduce((s, r) => s + r.avg_pct, 0) /
        attendanceSeries.length;
      attendanceAverage = Math.round(allAvg * 10) / 10;
    }

    // 4. Compute score
    const totalSections = sections.length;
    const activeSections = sections.filter((s) => s.active).length;
    const sectionsPct =
      totalSections > 0 ? (activeSections / totalSections) * 100 : 0;

    const soulsTargetSum = sections.reduce(
      (sum, s) => sum + (s.souls_target ?? 0),
      0,
    );
    const capacityPct =
      soulsTargetSum > 0
        ? Math.min((activeMembersCount / soulsTargetSum) * 100, 100)
        : 0;

    let scoreValue: number;
    let breakdown: Array<{ label: string; value_pct: number; weight: number }>;

    if (attendanceAverage !== null) {
      scoreValue =
        attendanceAverage * 0.5 + sectionsPct * 0.3 + capacityPct * 0.2;
      breakdown = [
        {
          label: 'Attendance average',
          value_pct: attendanceAverage,
          weight: 0.5,
        },
        { label: 'Active sections', value_pct: sectionsPct, weight: 0.3 },
        { label: 'Capacity filled', value_pct: capacityPct, weight: 0.2 },
      ];
    } else {
      scoreValue = sectionsPct * 0.6 + capacityPct * 0.4;
      breakdown = [
        {
          label: 'Active sections',
          value_pct: sectionsPct,
          weight: 0.6,
        },
        {
          label: 'Capacity filled',
          value_pct: capacityPct,
          weight: 0.4,
        },
      ];
    }

    scoreValue = Math.round(scoreValue * 10) / 10;

    const grade = this.computeGrade(scoreValue);

    // 5. Map upcoming events
    const upcoming_events = upcomingRaw.map((a) => ({
      activity_id: a.activity_id,
      name: a.name,
      kind: a.activity_types?.code ?? null,
      activity_date: a.activity_date?.toISOString().split('T')[0] ?? null,
      section_name: clubTypeSectionName(a.club_sections?.club_types?.name),
    }));

    // 6. Count members whose class is completed (legacy APPROVED or INVESTIDO,
    //    operational records only) in the active ecclesiastical year, scoped
    //    to this club via:
    //    unit_members → units.club_section_id → club_sections.main_club_id
    let investidos_year = 0;
    if (sectionIds.length > 0) {
      let activeYear: { year_id: number } | null = null;
      try {
        activeYear = await this.ecclesiasticalYear.getCurrentYear();
      } catch (err) {
        if (!(
          err instanceof AppNotFoundException &&
          err.code === ErrorCode.CLASS_ACTIVE_YEAR_NOT_FOUND
        )) {
          throw err;
        }
      }

      if (activeYear) {
        // Collect user_ids that are active unit members of this club
        const clubMemberIds = await this.prisma.unit_members.findMany({
          where: {
            active: true,
            units: { club_section_id: { in: sectionIds } },
          },
          select: { user_id: true },
          distinct: ['user_id'],
        });

        if (clubMemberIds.length > 0) {
          const userIds = clubMemberIds.map((m) => m.user_id);
          investidos_year = await this.prisma.enrollments.count({
            where: {
              user_id: { in: userIds },
              ecclesiastical_year_id: activeYear.year_id,
              investiture_status: { in: ['APPROVED', 'INVESTIDO'] },
              record_kind: 'OPERATIONAL',
              active: true,
            },
          });
        }
      }
    }

    return {
      status: 'ok',
      data: {
        attendance: attendanceSeries,
        attendance_average: attendanceAverage,
        score: { value: scoreValue, grade, breakdown },
        upcoming_events,
        funnel: {
          pending_requests: pendingCount,
          active_members: activeMembersCount,
          investidos_year,
        },
      },
    };
  }

  /**
   * GET /clubs/:clubId/history
   *
   * Returns paginated audit log entries for the club.
   * Supports cursor-based pagination descending by audit_log_id.
   */
  async getClubHistory(
    clubId: number,
    opts: { limit?: number; cursor?: string },
  ): Promise<ListByClubResult> {
    await this.findOne(clubId);
    const cursorBigInt =
      opts.cursor !== undefined ? BigInt(opts.cursor) : undefined;
    return this.auditLogs.listByClub(clubId, {
      limit: opts.limit,
      cursor: cursorBigInt,
    });
  }

  private computeGrade(score: number): string {
    if (score >= 90) return 'A';
    if (score >= 80) return 'B+';
    if (score >= 70) return 'B';
    if (score >= 60) return 'C+';
    if (score >= 50) return 'C';
    if (score >= 40) return 'D';
    return 'F';
  }

  /** Returns ISO week number (1-52/53) for a given date */
  private getISOWeek(date: Date): number {
    const d = new Date(
      Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()),
    );
    const dayNum = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    return Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  }

  // ========================================
  // HELPERS
  // ========================================

  private async validateRoleSlot(
    sectionId: number,
    roleId: string,
    startDate: Date,
    ecclesiasticalYearId: number,
    endDate?: Date | null,
    excludeAssignmentId?: string,
    status: string | null = 'active',
  ): Promise<void> {
    if (status !== 'active') return;
    const role = await this.prisma.roles.findUnique({
      where: { role_id: roleId },
      select: { role_name: true },
    });

    if (!role) return;

    const roleName = role.role_name.toLowerCase();

    // 1. Check max_per_section from role_slot_limits, with canonical fallback
    // for core leadership roles. This makes the invariant effective even when
    // the seed was not applied in an environment.
    const slotLimit = await this.prisma.role_slot_limits.findUnique({
      where: { role_id: roleId },
    });
    const maxPerSection = this.getEffectiveMaxPerSection(
      roleName,
      slotLimit?.max_per_section,
    );

    if (maxPerSection != null) {
      const where: Prisma.club_role_assignmentsWhereInput = {
        club_section_id: sectionId,
        role_id: roleId,
        active: true,
        status: 'active',
        start_date: { lte: endDate ?? new Date('9999-12-31T00:00:00Z') },
        OR: [{ end_date: null }, { end_date: { gte: startDate } }],
        ...(excludeAssignmentId
          ? { assignment_id: { not: excludeAssignmentId } }
          : {}),
        ecclesiastical_year_id: ecclesiasticalYearId,
      };
      const assignments = await this.prisma.club_role_assignments.findMany({
        where,
        select: { start_date: true, end_date: true },
      });

      if (this.roleSlotPeak(assignments, startDate, endDate) >= maxPerSection) {
        throw new AppConflictException(ErrorCode.CLUB_ROLE_SLOT_LIMIT_REACHED);
      }
    }

    // 2. Mutual exclusivity: secretary / treasurer vs secretary-treasurer
    if (roleName === ClubRole.SECRETARY || roleName === ClubRole.TREASURER) {
      const secTreasRoles = await this.prisma.roles.findMany({
        where: {
          role_name: { in: [ClubRole.SECRETARY_TREASURER] },
          active: true,
        },
        select: { role_id: true },
      });

      if (secTreasRoles.length > 0) {
        const secTreasRoleIds = secTreasRoles.map((item) => item.role_id);
        const hasSecTreas = await this.prisma.club_role_assignments.findMany({
          where: {
            club_section_id: sectionId,
            role_id: { in: secTreasRoleIds },
            active: true,
            status: 'active',
            ecclesiastical_year_id: ecclesiasticalYearId,
            start_date: { lte: endDate ?? new Date('9999-12-31T00:00:00Z') },
            OR: [{ end_date: null }, { end_date: { gte: startDate } }],
            ...(excludeAssignmentId
              ? { assignment_id: { not: excludeAssignmentId } }
              : {}),
          },
          select: { start_date: true, end_date: true },
        });

        if (this.roleSlotPeak(hasSecTreas, startDate, endDate)) {
          throw new AppConflictException(
            ErrorCode.CLUB_ROLE_EXCLUSIVE_CONFLICT,
          );
        }
      }
    }

    if (roleName === ClubRole.SECRETARY_TREASURER) {
      const conflictingRoles = await this.prisma.roles.findMany({
        where: {
          role_name: { in: [ClubRole.SECRETARY, ClubRole.TREASURER] },
          active: true,
        },
        select: { role_id: true, role_name: true },
      });

      if (conflictingRoles.length > 0) {
        const conflictingIds = conflictingRoles.map((r) => r.role_id);
        const existingConflict =
          await this.prisma.club_role_assignments.findMany({
            where: {
              club_section_id: sectionId,
              role_id: { in: conflictingIds },
              active: true,
              status: 'active',
              ecclesiastical_year_id: ecclesiasticalYearId,
              start_date: { lte: endDate ?? new Date('9999-12-31T00:00:00Z') },
              OR: [{ end_date: null }, { end_date: { gte: startDate } }],
              ...(excludeAssignmentId
                ? { assignment_id: { not: excludeAssignmentId } }
                : {}),
            },
            select: { start_date: true, end_date: true },
          });

        if (this.roleSlotPeak(existingConflict, startDate, endDate)) {
          throw new AppConflictException(
            ErrorCode.CLUB_ROLE_EXCLUSIVE_CONFLICT,
          );
        }
      }
    }
  }

  private fullName(
    user: { name: string | null; paternal_last_name: string | null } | null,
  ): string {
    return [user?.name, user?.paternal_last_name].filter(Boolean).join(' ');
  }

  private roleAuditSnapshot(row: {
    status: string | null;
    active: boolean;
    start_date: Date;
    end_date: Date | null;
    expires_at: Date | null;
    ecclesiastical_year_id: number;
    club_section_id: number | null;
    roles: { role_name: string };
  }): AuditJson {
    return {
      role_name: row.roles.role_name,
      status: row.status,
      active: row.active,
      start_date: row.start_date.toISOString(),
      end_date: row.end_date?.toISOString() ?? null,
      expires_at: row.expires_at?.toISOString() ?? null,
      ecclesiastical_year_id: row.ecclesiastical_year_id,
      club_section_id: row.club_section_id,
    };
  }

  /**
   * A first director may be named without a membership request. Their only
   * registration step left can be choosing a club, which no longer applies;
   * the app would keep asking for it. Photo and personal data stay required.
   */
  private async closeClubSelection(
    tx: Prisma.TransactionClient,
    userId: string,
  ): Promise<void> {
    await tx.users_pr.updateMany({
      where: {
        user_id: userId,
        complete: false,
        profile_picture_complete: true,
        personal_info_complete: true,
      },
      data: {
        club_selection_complete: true,
        complete: true,
        date_completed: new Date(),
      },
    });
  }

  /**
   * Club + local field + business date of the section's local field, resolved
   * before the transaction. An unusable local-field timezone falls back to the
   * institutional one (an audit write must not fail on bad geography data).
   */
  private async resolveRoleAuditContext(clubSectionId: number | null) {
    const section =
      clubSectionId == null
        ? null
        : await this.prisma.club_sections.findUnique({
            where: { club_section_id: clubSectionId },
            select: {
              clubs: {
                select: {
                  club_id: true,
                  local_field_id: true,
                  local_fields: {
                    select: { local_field_id: true, timezone: true },
                  },
                },
              },
            },
          });
    const club = section?.clubs ?? null;
    if (!club) {
      return {
        clubId: undefined,
        localFieldId: null as number | null,
        now: new Date(),
        today: businessToday(),
        temporal: undefined,
      };
    }
    const classified = classifyLocalFieldTimezone(club.local_fields?.timezone);
    const timezone = classified.ok
      ? classified.value
      : ECCLESIASTICAL_YEAR_TIMEZONE;
    const context = this.temporalContexts.forLocalField({
      local_field_id: club.local_field_id,
      timezone,
    });
    return {
      clubId: club.club_id,
      localFieldId: club.local_field_id,
      now: context.now,
      today: businessToday(context.now, timezone),
      temporal: {
        businessDate: context.businessDate,
        businessTimezone: context.businessTimeZone,
      },
    };
  }

  private buildRoleAuditEvent(input: {
    action:
      | 'CLUB_ROLE_ASSIGNED'
      | 'CLUB_ROLE_UPDATED'
      | 'CLUB_ROLE_REVOKED'
      | 'DIRECTOR_SUCCEEDED';
    actorUserId: string;
    assignmentId: string;
    targetUserId: string;
    clubSectionId: number | null;
    context: Awaited<ReturnType<ClubsService['resolveRoleAuditContext']>>;
    before: AuditJson;
    after: AuditJson;
    summary: string;
  }): CriticalAuditEvent {
    const { context } = input;
    return {
      entityType: 'club_role_assignment',
      entityId: input.assignmentId,
      action: input.action,
      // One key per request-operation: a role mutation has no client
      // idempotency contract, so the key is a fresh UUID (never replayed).
      eventKey: `club-role-assignment:${input.action}:${randomUUID()}`,
      actor: {
        kind: 'user',
        userId: input.actorUserId,
        roleName: null,
        scope: { club_section_id: input.clubSectionId },
      },
      target: {
        userId: input.targetUserId,
        scope: {
          club_section_id: input.clubSectionId,
          club_id: context.clubId ?? null,
          local_field_id: context.localFieldId,
        },
      },
      before: input.before,
      after: input.after,
      clubId: context.clubId,
      summary: input.summary,
      effectiveAt: context.now,
      temporal: context.temporal,
      correlationId: getAuditCorrelationId(),
      result: 'succeeded',
    };
  }

  private async resolveRoleName(roleId: string): Promise<string> {
    const role = await this.prisma.roles.findUnique({
      where: { role_id: roleId },
      select: { role_name: true },
    });
    if (!role) {
      throw new AppBadRequestException(ErrorCode.CLUB_ROLE_NOT_FOUND);
    }
    return role.role_name;
  }

  private async assertDirectorAssignmentIsCurrentYear(
    roleId: string,
    ecclesiasticalYearId: number,
  ): Promise<void> {
    const role = await this.prisma.roles.findUnique({
      where: { role_id: roleId },
      select: { role_name: true },
    });
    if (!role || role.role_name.toLowerCase() !== ClubRole.DIRECTOR) {
      return;
    }

    const currentYear = await this.ecclesiasticalYear.getCurrentYear();
    if (ecclesiasticalYearId !== currentYear.year_id) {
      throw new AppBadRequestException(
        ErrorCode.CLUB_DIRECTOR_DESIGNATION_YEAR_INVALID,
      );
    }
  }

  private assertNotDesignatedStatus(status: string | undefined): void {
    if (status === 'designated') {
      throw new AppBadRequestException(
        ErrorCode.CLUB_DIRECTOR_DESIGNATION_YEAR_INVALID,
      );
    }
  }

  private assertValidRoleDateRange(startDate: Date, endDate?: Date | null) {
    if (endDate && this.utcDay(startDate) > this.utcDay(endDate)) {
      throw new AppBadRequestException(ErrorCode.CLUB_ROLE_DATE_RANGE_INVALID);
    }
  }

  private roleSlotPeak(
    assignments: Array<{ start_date: Date; end_date: Date | null }>,
    startDate: Date,
    endDate?: Date | null,
  ) {
    const events = new Map<number, number>();
    const start = this.utcDay(startDate),
      end = endDate ? this.utcDay(endDate) : Infinity;
    for (const assignment of assignments) {
      const lower = Math.max(start, this.utcDay(assignment.start_date));
      const assignmentEnd = assignment.end_date
        ? this.utcDay(assignment.end_date)
        : Infinity;
      const upper = Math.min(end, assignmentEnd);
      if (upper < lower) continue;
      events.set(lower, (events.get(lower) ?? 0) + 1);
      events.set(upper + 1, (events.get(upper + 1) ?? 0) - 1);
    }
    let current = 0,
      peak = 0;
    for (const [, delta] of [...events].sort(([a], [b]) => a - b))
      peak = Math.max(peak, (current += delta));
    return peak;
  }

  private utcDay(date: Date) {
    return Math.floor(date.getTime() / 86400000);
  }

  private async canSucceedSectionDirector(
    actorUserId: string,
    sectionId: number,
  ): Promise<boolean> {
    try {
      await this.assertCanSucceedSectionDirector(actorUserId, sectionId);
      return true;
    } catch (error) {
      if (error instanceof AppForbiddenException) return false;
      throw error;
    }
  }

  private async assertCanSucceedSectionDirector(
    actorUserId: string,
    sectionId: number,
  ): Promise<void> {
    const hasAllowedGlobalRole =
      await this.authorizationContext.hasAnyGlobalRole(actorUserId, [
        GlobalRole.SUPER_ADMIN,
        GlobalRole.ADMIN,
        GlobalRole.DIRECTOR_LF,
        GlobalRole.ASSISTANT_LF,
      ]);

    if (!hasAllowedGlobalRole) {
      throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
    }

    const section = await this.prisma.club_sections.findUnique({
      where: { club_section_id: sectionId },
      select: { main_club_id: true },
    });

    if (!section || section.main_club_id == null) {
      throw new AppNotFoundException(ErrorCode.CLUB_SECTION_NOT_FOUND);
    }

    const canManageClub = await this.authorizationContext.canManageClub(
      actorUserId,
      section.main_club_id,
    );

    if (!canManageClub) {
      throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
    }
  }

  private getEffectiveMaxPerSection(
    roleName: string,
    configuredMax: number | null | undefined,
  ): number | null {
    return effectiveMaxPerSection(roleName, configuredMax);
  }

  private async getActiveEcclesiasticalYearId(): Promise<number> {
    try {
      const currentYear = await this.ecclesiasticalYear.getCurrentYear();
      return currentYear.year_id;
    } catch (err) {
      if (
        err instanceof AppNotFoundException &&
        err.code === ErrorCode.CLASS_ACTIVE_YEAR_NOT_FOUND
      ) {
        throw new AppBadRequestException(ErrorCode.CLUB_NO_ACTIVE_YEAR);
      }
      throw err;
    }
  }

  private async resolveRoleId(
    dto: Pick<AssignRoleDto, 'role_id' | 'role'>,
  ): Promise<string> {
    if (dto.role_id) {
      const roleById = await this.prisma.roles.findFirst({
        where: {
          role_id: dto.role_id,
          role_category: 'CLUB',
          active: true,
        },
        select: { role_id: true },
      });
      if (!roleById) {
        throw new AppBadRequestException(ErrorCode.CLUB_ROLE_NOT_FOUND);
      }
      return roleById.role_id;
    }

    if (!dto.role) {
      throw new AppBadRequestException(ErrorCode.CLUB_ROLE_IDENTIFIER_REQUIRED);
    }

    const normalizedRoleName = dto.role.trim().toLowerCase();
    if (!normalizedRoleName) {
      throw new AppBadRequestException(ErrorCode.CLUB_ROLE_IDENTIFIER_REQUIRED);
    }

    const role = await this.prisma.roles.findFirst({
      where: {
        role_name: normalizedRoleName,
        role_category: 'CLUB',
        active: true,
      },
      select: { role_id: true },
    });

    if (!role) {
      throw new AppBadRequestException(ErrorCode.CLUB_ROLE_NOT_FOUND);
    }

    return role.role_id;
  }

  private async resolvePrivateProfileUrl(
    value: string | null | undefined,
  ): Promise<string | null> {
    if (!value) return null;

    try {
      return await this.fileStorage.getSignedDownloadUrl(
        StorageBucketAlias.USER_PROFILES,
        value,
        {
          expiresInSeconds: ClubsService.PRIVATE_ASSET_URL_TTL_SECONDS,
        },
      );
    } catch (error) {
      this.logger.warn(
        'Failed to generate signed URL for club member profile. Returning original value.',
        error,
      );
      return value;
    }
  }

  private emitRealtimeInvalidation(
    sectionId: number | null | undefined,
    entityId: number | string,
    action: 'CREATED' | 'UPDATED' | 'DELETED',
    actorId?: string,
  ): void {
    if (!sectionId) return;
    this.notificationsService
      .sendSilentToSection({
        sectionId,
        resource: 'members',
        action,
        entityId,
        actorId: actorId ?? 'system',
        timestamp: new Date().toISOString(),
      })
      .catch((err: Error) =>
        this.logger.error(
          `emitRealtimeInvalidation failed (section=${sectionId}, entity=${entityId}, action=${action}): ${err.message}`,
        ),
      );
  }
}
