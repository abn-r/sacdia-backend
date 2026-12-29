import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import {
  AppBadRequestException,
  AppConflictException,
  AppForbiddenException,
  AppInternalServerErrorException,
  AppNotFoundException,
  AppUnprocessableEntityException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { fileBufferMatchesDeclaredMime } from '../common/pipes/file-validation.pipe';
import { FieldPaymentOrdersFlagService } from '../field-payment-orders/field-payment-orders-flag.service';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  PaginationDto,
  PaginatedResult,
  createPaginatedResult,
} from '../common/dto/pagination.dto';
import { UnionMembersListQueryDto } from './dto/union-members-list-query.dto';
import { CamporeeMembersListQueryDto } from './dto/camporee-members-list-query.dto';
import {
  CamporeeSectionRegistrationDto,
  type SectionRegistrationDisposition,
  type SectionRegistrationStatus,
} from './dto/camporee-section-registration.dto';
import { CreateCamporeeDto } from './dto/create-camporee.dto';
import { UpdateCamporeeDto } from './dto/update-camporee.dto';
import { CreateUnionCamporeeDto } from './dto/create-union-camporee.dto';
import { UpdateUnionCamporeeDto } from './dto/update-union-camporee.dto';
import { RegisterMemberDto } from './dto/register-member.dto';
import { EnrollClubDto } from './dto/enroll-club.dto';
import { CreatePaymentDto } from './dto/create-payment.dto';
import { UpdatePaymentDto } from './dto/update-payment.dto';
import { buildPartialUpdate } from '../common/utils/dto.utils';
import {
  FILE_STORAGE_SERVICE,
  StorageBucketAlias,
} from '../common/services/file-storage.service';
import type { FileStorageService } from '../common/services/file-storage.service';
import {
  CANONICAL_CLUB_ASSIGNMENT_ORDER,
  type AuthorizationSnapshot,
  type ClubAuthorizationGrant,
  type GlobalAuthorizationGrant,
} from '../common/services/authorization-context.service';
import { resolveActorTerritoryScope } from '../common/authorization/actor-territory-scope';
import { CAMPOREE_TERRITORY_WRITE_ROLES } from '../common/authorization/role-sets';
import { AchievementsService } from '../achievements/achievements.service';
import pLimit from 'p-limit';
import {
  CamporeeLifecyclePolicy,
  type CamporeeLifecycleContext,
  type CamporeePhase,
} from './policies';
import { ClubRole, GlobalRole } from '../common/authorization/roles';

// Module-level concurrency cap for applySignedPrivateUrls fan-out.
// Phase 1 (USER_PROFILES public bucket) makes the call synchronous, so
// this limiter is a no-op in practice. Kept as defense-in-depth for
// future regressions where any other private bucket might re-enter the
// same code path.
export const PROFILE_URL_LIMITER = pLimit(20);

type CamporeeRegistrationDb = Pick<
  Prisma.TransactionClient,
  | 'local_camporees'
  | 'union_camporees'
  | 'club_sections'
  | 'clubs'
  | 'camporee_clubs'
  | 'union_camporee_local_fields'
  | 'users'
  | 'club_role_assignments'
  | '$queryRaw'
>;

type CamporeeAccessScope =
  | { type: 'local_field'; id: number }
  | { type: 'union'; id: number }
  | { type: 'division'; id: number }
  | { type: 'denied' }
  | null;

@Injectable()
export class CamporeesService {
  private readonly logger = new Logger(CamporeesService.name);
  private static readonly PRIVATE_ASSET_URL_TTL_SECONDS = 300;
  private static readonly ELIGIBLE_CAMPOREE_INSURANCE_TYPES = [
    'CAMPOREE',
    'GENERAL_ACTIVITIES',
  ] as const;
  private static readonly DEFAULT_CAMPOREE_TIMEZONE = 'America/Mexico_City';

  private static isEligibleCamporeeInsuranceType(insuranceType: string) {
    return (
      CamporeesService.ELIGIBLE_CAMPOREE_INSURANCE_TYPES as readonly string[]
    ).includes(insuranceType);
  }

  constructor(
    private readonly prisma: PrismaService,
    @Inject(FILE_STORAGE_SERVICE)
    private readonly fileStorage: FileStorageService,
    private readonly notificationsService: NotificationsService,
    private readonly achievementsService: AchievementsService,
    private readonly camporeeLifecyclePolicy: CamporeeLifecyclePolicy,
    private readonly fieldPaymentOrdersFlag: FieldPaymentOrdersFlagService,
  ) {}

  // Task 3 implements the contextual GET contract.
  async getActiveSectionRegistration(
    camporeeId: number,
    actorId: string,
    authorization: AuthorizationSnapshot,
  ): Promise<CamporeeSectionRegistrationDto> {
    void actorId;
    const activeGrant = this.resolveActiveClubGrant(authorization);
    const { camporee, section } =
      await this.loadActiveSectionRegistrationContext(
        this.prisma,
        camporeeId,
        activeGrant,
      );

    const enrollment = await this.prisma.camporee_clubs.findFirst({
      where: {
        camporee_id: camporeeId,
        club_section_id: section.club_section_id,
        active: true,
      },
      select: {
        camporee_club_id: true,
        status: true,
        created_at: true,
        registrar: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
            maternal_last_name: true,
          },
        },
      },
    });

    const disposition = this.resolveClubRegistrationDisposition(camporee);
    const clubTypeIncluded =
      section?.active === true &&
      section.club_types.active === true &&
      this.isClubTypeIncludedInCamporee(section.club_type_id, camporee);

    return this.mapActiveSectionRegistration({
      camporeeId,
      activeGrant,
      section,
      enrollment,
      disposition,
      clubTypeIncluded,
    });
  }

  async registerActiveSection(
    camporeeId: number,
    actorId: string,
    authorization: AuthorizationSnapshot,
  ): Promise<CamporeeSectionRegistrationDto> {
    const activeGrant = this.resolveActiveClubGrant(authorization);

    // Permissions on the grant are not enough: only the exact active director
    // role may create an enrollment for its own section.
    if (activeGrant.role_name !== ClubRole.DIRECTOR) {
      throw new AppForbiddenException(
        ErrorCode.CAMPOREE_ACTIVE_SECTION_REQUIRED,
      );
    }

    try {
      const outcome = await this.prisma.$transaction(async (tx) => {
        await this.lockLocalCamporeeRegistrationGate(
          tx,
          camporeeId,
          activeGrant,
        );
        const { camporee, section } =
          await this.loadActiveSectionRegistrationContext(
            tx,
            camporeeId,
            activeGrant,
          );
        const disposition = this.resolveClubRegistrationDisposition(camporee);

        if (
          !section.club_types.active ||
          !this.isClubTypeIncludedInCamporee(section.club_type_id, camporee)
        ) {
          throw new AppForbiddenException(
            ErrorCode.CAMPOREE_ACTIVE_SECTION_REQUIRED,
          );
        }

        const existingEnrollment = await this.findActiveSectionEnrollment(
          tx,
          camporeeId,
          section.club_section_id,
        );
        if (existingEnrollment) {
          return {
            camporee,
            section,
            enrollment: existingEnrollment,
            disposition,
            created: false,
          };
        }

        if (
          disposition === 'not_open_yet' ||
          disposition === 'manually_frozen'
        ) {
          throw new AppBadRequestException(
            ErrorCode.CAMPOREE_CLUB_REGISTRATION_CLOSED,
          );
        }

        const enrollment = await tx.camporee_clubs.create({
          data: {
            camporee_id: camporeeId,
            camporee_type: 'local',
            club_section_id: section.club_section_id,
            club_id: section.clubs.club_id,
            registered_by: actorId,
            status:
              disposition === 'late_approval_required'
                ? 'pending_approval'
                : 'registered',
            active: true,
          },
          select: {
            camporee_club_id: true,
            status: true,
            created_at: true,
            registrar: {
              select: {
                user_id: true,
                name: true,
                paternal_last_name: true,
                maternal_last_name: true,
              },
            },
          },
        });

        return {
          camporee,
          section,
          enrollment,
          disposition,
          created: true,
        };
      });

      if (outcome.created && outcome.disposition === 'late_approval_required') {
        this.notifyLateActiveSectionRegistration(
          camporeeId,
          outcome.camporee.local_field_id,
        );
      }

      return this.mapActiveSectionRegistration({
        camporeeId,
        activeGrant,
        section: outcome.section,
        enrollment: outcome.enrollment,
        disposition: outcome.disposition,
        clubTypeIncluded: true,
      });
    } catch (error) {
      if (!this.isLocalActiveSectionUniqueConstraintError(error)) {
        throw error;
      }

      // PostgreSQL aborts a transaction after a unique violation. Recover the
      // winner through the root client, outside the invalid transaction.
      const { camporee, section } =
        await this.loadActiveSectionRegistrationContext(
          this.prisma,
          camporeeId,
          activeGrant,
        );
      if (
        !section.club_types.active ||
        !this.isClubTypeIncludedInCamporee(section.club_type_id, camporee)
      ) {
        throw new AppForbiddenException(
          ErrorCode.CAMPOREE_ACTIVE_SECTION_REQUIRED,
        );
      }

      const winner = await this.findActiveSectionEnrollment(
        this.prisma,
        camporeeId,
        section.club_section_id,
      );
      if (!winner) {
        throw error;
      }

      return this.mapActiveSectionRegistration({
        camporeeId,
        activeGrant,
        section,
        enrollment: winner,
        disposition: this.resolveClubRegistrationDisposition(camporee),
        clubTypeIncluded: true,
      });
    }
  }

  // ========================================
  // CRUD FOR LOCAL_CAMPOREES
  // ========================================

  /**
   * Find all local camporees with pagination
   * @param filters - Filter by active status and included club type
   * @param pagination - Pagination parameters
   */
  async findAll(
    filters?: { active?: boolean; clubTypeId?: number },
    pagination?: PaginationDto,
    authorization?: AuthorizationSnapshot,
  ): Promise<PaginatedResult<any>> {
    const where: any = {};

    if (filters?.active !== undefined) {
      where.active = filters.active;
    }

    this.applyClubTypeListFilter(where, filters?.clubTypeId);
    this.applyCamporeeScope(where, authorization);

    const [data, total] = await Promise.all([
      this.prisma.local_camporees.findMany({
        where,
        include: {
          local_fields: {
            select: {
              local_field_id: true,
              name: true,
              abbreviation: true,
            },
          },
          ecclesiastical_year_relation: {
            select: {
              year_id: true,
              start_date: true,
              end_date: true,
            },
          },
          _count: {
            select: CamporeesService.listCounterSelect(),
          },
        },
        orderBy: { created_at: 'desc' },
        skip: pagination?.skip ?? 0,
        take: pagination?.take ?? 20,
      }),
      this.prisma.local_camporees.count({ where }),
    ]);

    const counted = await this.withListCounters(data, 'camporee_id');
    return createPaginatedResult(
      counted.map((row) => this.withPhase(row)),
      total,
      pagination ?? new PaginationDto(),
    );
  }

  /**
   * Find a single local camporee by ID
   * @param camporeeId - The local_camporee_id
   */
  async findOne(camporeeId: number) {
    const camporee = await this.prisma.local_camporees.findUnique({
      where: { local_camporee_id: camporeeId },
      include: {
        local_fields: {
          select: {
            local_field_id: true,
            name: true,
            abbreviation: true,
          },
        },
        ecclesiastical_year_relation: {
          select: {
            year_id: true,
            start_date: true,
            end_date: true,
          },
        },
        attending_members_camporees: {
          where: { active: true },
          select: {
            camporee_member_id: true,
            user_id: true,
            insurance_verified: true,
          },
        },
      },
    });

    if (!camporee) {
      throw new AppNotFoundException(ErrorCode.CAMPOREE_NOT_FOUND, {
        id: camporeeId,
      });
    }

    return this.withPhase(camporee);
  }

  /**
   * Create a new local camporee
   * @param dto - Create camporee DTO
   * @param createdBy - User ID creating the camporee (not used in schema but kept for future use)
   */
  async create(
    dto: CreateCamporeeDto,
    createdBy: string,
    authorization?: AuthorizationSnapshot,
  ) {
    this.assertTimezoneInput(dto.timezone);
    await this.assertCanManageLocalField(dto.local_field_id, authorization);
    const lifecycle = this.lifecycleContextFromDto(dto);
    this.camporeeLifecyclePolicy.assertDateOrder(lifecycle);

    // Get the active ecclesiastical year
    const activeYear = await this.prisma.ecclesiastical_years.findFirst({
      where: { active: true },
      orderBy: { start_date: 'desc' },
    });

    if (!activeYear) {
      throw new AppBadRequestException(ErrorCode.CAMPOREE_YEAR_NOT_ACTIVE);
    }

    // Validate local field exists
    const localField = await this.prisma.local_fields.findUnique({
      where: { local_field_id: dto.local_field_id },
    });

    if (!localField) {
      throw new AppNotFoundException(ErrorCode.CAMPOREE_LOCAL_FIELD_NOT_FOUND, {
        id: dto.local_field_id,
      });
    }

    return this.prisma.local_camporees.create({
      data: {
        name: dto.name,
        description: dto.description,
        start_date: new Date(dto.start_date),
        end_date: new Date(dto.end_date),
        timezone: lifecycle.timezone,
        ...(typeof dto.timezone === 'string'
          ? {
              timezone_verified_at: new Date(),
              timezone_verified_by: createdBy,
            }
          : {}),
        club_registration_opens_at: dto.club_registration_opens_at
          ? new Date(dto.club_registration_opens_at)
          : null,
        club_registration_deadline: dto.club_registration_deadline
          ? new Date(dto.club_registration_deadline)
          : null,
        member_registration_deadline: dto.member_registration_deadline
          ? new Date(dto.member_registration_deadline)
          : null,
        payment_deadline: dto.payment_deadline
          ? new Date(dto.payment_deadline)
          : null,
        agenda_visible_from: dto.agenda_visible_from
          ? new Date(dto.agenda_visible_from)
          : null,
        ...(dto.orders_enabled !== undefined
          ? { orders_enabled: dto.orders_enabled }
          : {}),
        ...(dto.orders_opens_at !== undefined
          ? {
              orders_opens_at: dto.orders_opens_at
                ? new Date(dto.orders_opens_at)
                : null,
            }
          : {}),
        ...(dto.orders_deadline !== undefined
          ? {
              orders_deadline: dto.orders_deadline
                ? new Date(dto.orders_deadline)
                : null,
            }
          : {}),
        ...(dto.supply_edit_cutoff_local_time !== undefined
          ? {
              supply_edit_cutoff_local_time: dto.supply_edit_cutoff_local_time,
            }
          : {}),
        local_field_id: dto.local_field_id,
        includes_adventurers: dto.includes_adventurers,
        includes_pathfinders: dto.includes_pathfinders,
        includes_master_guides: dto.includes_master_guides,
        local_camporee_place: dto.local_camporee_place,
        lat: dto.lat,
        long: dto.long,
        registration_cost: dto.registration_cost,
        ecclesiastical_year: activeYear.year_id,
        active: true,
      },
      include: {
        local_fields: {
          select: {
            local_field_id: true,
            name: true,
            abbreviation: true,
          },
        },
        ecclesiastical_year_relation: {
          select: {
            year_id: true,
            start_date: true,
            end_date: true,
          },
        },
      },
    });
  }

  /**
   * Update a local camporee
   * @param camporeeId - The local_camporee_id
   * @param dto - Update camporee DTO
   */
  async update(
    camporeeId: number,
    dto: UpdateCamporeeDto,
    actorUserId?: string,
  ) {
    this.assertTimezoneInput(dto.timezone);
    const existing = await this.findOne(camporeeId);
    this.camporeeLifecyclePolicy.assertDateOrder(
      this.lifecycleContextFromDto(dto, existing),
    );

    // Build update object with only defined fields, converting date fields
    const updateData = {
      ...buildPartialUpdate(dto, [
        'start_date',
        'end_date',
        'club_registration_opens_at',
        'club_registration_deadline',
        'member_registration_deadline',
        'payment_deadline',
        'agenda_visible_from',
        'orders_opens_at',
        'orders_deadline',
      ]),
      ...(typeof dto.timezone === 'string' && actorUserId
        ? {
            timezone_verified_at: new Date(),
            timezone_verified_by: actorUserId,
          }
        : {}),
      modified_at: new Date(),
    };

    return this.prisma.local_camporees.update({
      where: { local_camporee_id: camporeeId },
      data: updateData,
      include: {
        local_fields: {
          select: {
            local_field_id: true,
            name: true,
            abbreviation: true,
          },
        },
        ecclesiastical_year_relation: {
          select: {
            year_id: true,
            start_date: true,
            end_date: true,
          },
        },
      },
    });
  }

  /**
   * Soft delete a local camporee (set active = false)
   * @param camporeeId - The local_camporee_id
   */
  async remove(camporeeId: number) {
    await this.findOne(camporeeId);

    return this.prisma.local_camporees.update({
      where: { local_camporee_id: camporeeId },
      data: {
        active: false,
        modified_at: new Date(),
      },
    });
  }

  // ========================================
  // CRUD FOR UNION_CAMPOREES
  // ========================================

  /**
   * Find all union camporees with pagination and filters
   * @param filters - Filter by union_id, active status, or ecclesiastical year
   * @param pagination - Pagination parameters
   * @param authorization - Authorization snapshot for scoping
   */
  async findAllUnion(
    filters?: { union_id?: number; active?: boolean; year?: number },
    pagination?: PaginationDto,
    authorization?: AuthorizationSnapshot,
  ): Promise<PaginatedResult<any>> {
    const where: any = {};

    if (filters?.active !== undefined) {
      where.active = filters.active;
    }

    if (filters?.union_id !== undefined) {
      where.union_id = filters.union_id;
    }

    if (filters?.year !== undefined) {
      where.ecclesiastical_year = filters.year;
    }

    this.applyUnionCamporeeScope(where, authorization);

    const [data, total] = await Promise.all([
      this.prisma.union_camporees.findMany({
        where,
        include: {
          unions: {
            select: {
              union_id: true,
              name: true,
              abbreviation: true,
            },
          },
          ecclesiastical_year_relation: {
            select: {
              year_id: true,
              start_date: true,
              end_date: true,
            },
          },
          union_camporee_local_fields: {
            where: { active: true },
            include: {
              local_fields: {
                select: {
                  local_field_id: true,
                  name: true,
                  abbreviation: true,
                },
              },
            },
          },
          _count: {
            select: {
              ...CamporeesService.listCounterSelect(),
              union_camporee_local_fields: { where: { active: true } },
            },
          },
        },
        orderBy: { created_at: 'desc' },
        skip: pagination?.skip ?? 0,
        take: pagination?.take ?? 20,
      }),
      this.prisma.union_camporees.count({ where }),
    ]);

    const counted = await this.withListCounters(data, 'union_camporee_id');
    return createPaginatedResult(
      counted.map((row) => this.withPhase(row)),
      total,
      pagination ?? new PaginationDto(),
    );
  }

  /**
   * Find a single union camporee by ID with local fields
   * @param camporeeId - The union_camporee_id
   */
  async findOneUnion(camporeeId: number) {
    const camporee = await this.prisma.union_camporees.findUnique({
      where: { union_camporee_id: camporeeId },
      include: {
        unions: {
          select: {
            union_id: true,
            name: true,
            abbreviation: true,
          },
        },
        ecclesiastical_year_relation: {
          select: {
            year_id: true,
            start_date: true,
            end_date: true,
          },
        },
        union_camporee_local_fields: {
          where: { active: true },
          include: {
            local_fields: {
              select: {
                local_field_id: true,
                name: true,
                abbreviation: true,
              },
            },
          },
        },
      },
    });

    if (!camporee) {
      throw new AppNotFoundException(
        ErrorCode.CAMPOREE_UNION_CAMPOREE_NOT_FOUND,
        { id: camporeeId },
      );
    }

    return this.withPhase(camporee);
  }

  /**
   * Create a new union camporee with optional local field associations
   * @param dto - Create union camporee DTO
   * @param createdBy - User ID creating the camporee
   * @param authorization - Authorization snapshot for scope validation
   */
  async createUnion(
    dto: CreateUnionCamporeeDto,
    createdBy: string,
    authorization?: AuthorizationSnapshot,
  ) {
    this.assertTimezoneInput(dto.timezone);
    await this.assertCanManageUnion(dto.union_id, authorization);
    const lifecycle = this.lifecycleContextFromDto(dto);
    this.camporeeLifecyclePolicy.assertDateOrder(lifecycle);

    // Get the active ecclesiastical year
    const activeYear = await this.prisma.ecclesiastical_years.findFirst({
      where: { active: true },
      orderBy: { start_date: 'desc' },
    });

    if (!activeYear) {
      throw new AppBadRequestException(ErrorCode.CAMPOREE_YEAR_NOT_ACTIVE);
    }

    // Validate union exists
    const union = await this.prisma.unions.findUnique({
      where: { union_id: dto.union_id },
    });

    if (!union) {
      throw new AppNotFoundException(ErrorCode.CAMPOREE_UNION_NOT_FOUND, {
        id: dto.union_id,
      });
    }

    // Validate local fields belong to the union (if provided)
    if (dto.local_field_ids?.length) {
      const localFields = await this.prisma.local_fields.findMany({
        where: {
          local_field_id: { in: dto.local_field_ids },
          union_id: dto.union_id,
        },
      });

      if (localFields.length !== dto.local_field_ids.length) {
        throw new AppBadRequestException(
          ErrorCode.CAMPOREE_LOCAL_FIELD_INVALID,
        );
      }
    }

    return this.prisma.$transaction(async (tx) => {
      // Create the union camporee
      const camporee = await tx.union_camporees.create({
        data: {
          name: dto.name,
          description: dto.description,
          start_date: new Date(dto.start_date),
          end_date: new Date(dto.end_date),
          timezone: lifecycle.timezone,
          ...(typeof dto.timezone === 'string'
            ? {
                timezone_verified_at: new Date(),
                timezone_verified_by: createdBy,
              }
            : {}),
          club_registration_opens_at: dto.club_registration_opens_at
            ? new Date(dto.club_registration_opens_at)
            : null,
          club_registration_deadline: dto.club_registration_deadline
            ? new Date(dto.club_registration_deadline)
            : null,
          member_registration_deadline: dto.member_registration_deadline
            ? new Date(dto.member_registration_deadline)
            : null,
          payment_deadline: dto.payment_deadline
            ? new Date(dto.payment_deadline)
            : null,
          agenda_visible_from: dto.agenda_visible_from
            ? new Date(dto.agenda_visible_from)
            : null,
          ...(dto.orders_enabled !== undefined
            ? { orders_enabled: dto.orders_enabled }
            : {}),
          ...(dto.orders_opens_at !== undefined
            ? {
                orders_opens_at: dto.orders_opens_at
                  ? new Date(dto.orders_opens_at)
                  : null,
              }
            : {}),
          ...(dto.orders_deadline !== undefined
            ? {
                orders_deadline: dto.orders_deadline
                  ? new Date(dto.orders_deadline)
                  : null,
              }
            : {}),
          ...(dto.supply_edit_cutoff_local_time !== undefined
            ? {
                supply_edit_cutoff_local_time:
                  dto.supply_edit_cutoff_local_time,
              }
            : {}),
          union_id: dto.union_id,
          includes_adventurers: dto.includes_adventurers,
          includes_pathfinders: dto.includes_pathfinders,
          includes_master_guides: dto.includes_master_guides,
          union_camporee_place: dto.union_camporee_place,
          lat: dto.lat,
          long: dto.long,
          registration_cost: dto.registration_cost,
          ecclesiastical_year: activeYear.year_id,
          active: true,
        },
      });

      // Create local field associations if provided
      if (dto.local_field_ids?.length) {
        await tx.union_camporee_local_fields.createMany({
          data: dto.local_field_ids.map((localFieldId) => ({
            union_camporee_lf_id: camporee.union_camporee_id,
            local_field_id: localFieldId,
            active: true,
          })),
        });
      }

      // Return with relations
      return tx.union_camporees.findUnique({
        where: { union_camporee_id: camporee.union_camporee_id },
        include: {
          unions: {
            select: {
              union_id: true,
              name: true,
              abbreviation: true,
            },
          },
          ecclesiastical_year_relation: {
            select: {
              year_id: true,
              start_date: true,
              end_date: true,
            },
          },
          union_camporee_local_fields: {
            where: { active: true },
            include: {
              local_fields: {
                select: {
                  local_field_id: true,
                  name: true,
                  abbreviation: true,
                },
              },
            },
          },
        },
      });
    });
  }

  /**
   * Update a union camporee
   * @param camporeeId - The union_camporee_id
   * @param dto - Update union camporee DTO
   */
  async updateUnion(
    camporeeId: number,
    dto: UpdateUnionCamporeeDto,
    actorUserId?: string,
  ) {
    this.assertTimezoneInput(dto.timezone);
    const existing = await this.findOneUnion(camporeeId);
    this.camporeeLifecyclePolicy.assertDateOrder(
      this.lifecycleContextFromDto(dto, existing),
    );

    const { local_field_ids, ...fieldsToUpdate } = dto;

    // Build update object with only defined fields, converting date fields
    const updateData = {
      ...buildPartialUpdate(fieldsToUpdate, [
        'start_date',
        'end_date',
        'club_registration_opens_at',
        'club_registration_deadline',
        'member_registration_deadline',
        'payment_deadline',
        'agenda_visible_from',
        'orders_opens_at',
        'orders_deadline',
      ]),
      ...(typeof dto.timezone === 'string' && actorUserId
        ? {
            timezone_verified_at: new Date(),
            timezone_verified_by: actorUserId,
          }
        : {}),
      modified_at: new Date(),
    };

    return this.prisma.$transaction(async (tx) => {
      // Update the camporee itself
      const camporee = await tx.union_camporees.update({
        where: { union_camporee_id: camporeeId },
        data: updateData,
      });

      // Update local field associations if provided
      if (local_field_ids !== undefined) {
        // Validate local fields belong to the union
        if (local_field_ids.length) {
          const localFields = await tx.local_fields.findMany({
            where: {
              local_field_id: { in: local_field_ids },
              union_id: camporee.union_id,
            },
          });

          if (localFields.length !== local_field_ids.length) {
            throw new AppBadRequestException(
              ErrorCode.CAMPOREE_LOCAL_FIELD_INVALID,
            );
          }
        }

        // Soft-delete existing associations
        await tx.union_camporee_local_fields.updateMany({
          where: { union_camporee_lf_id: camporeeId },
          data: { active: false, modified_at: new Date() },
        });

        // Create new associations
        if (local_field_ids.length) {
          for (const localFieldId of local_field_ids) {
            await tx.union_camporee_local_fields.upsert({
              where: {
                union_camporee_lf_id_local_field_id: {
                  union_camporee_lf_id: camporeeId,
                  local_field_id: localFieldId,
                },
              },
              update: { active: true, modified_at: new Date() },
              create: {
                union_camporee_lf_id: camporeeId,
                local_field_id: localFieldId,
                active: true,
              },
            });
          }
        }
      }

      // Return with relations
      return tx.union_camporees.findUnique({
        where: { union_camporee_id: camporeeId },
        include: {
          unions: {
            select: {
              union_id: true,
              name: true,
              abbreviation: true,
            },
          },
          ecclesiastical_year_relation: {
            select: {
              year_id: true,
              start_date: true,
              end_date: true,
            },
          },
          union_camporee_local_fields: {
            where: { active: true },
            include: {
              local_fields: {
                select: {
                  local_field_id: true,
                  name: true,
                  abbreviation: true,
                },
              },
            },
          },
        },
      });
    });
  }

  /**
   * Soft delete a union camporee (set active = false)
   * @param camporeeId - The union_camporee_id
   */
  async removeUnion(camporeeId: number) {
    await this.findOneUnion(camporeeId);

    return this.prisma.union_camporees.update({
      where: { union_camporee_id: camporeeId },
      data: {
        active: false,
        modified_at: new Date(),
      },
    });
  }

  // ========================================
  // MEMBER REGISTRATION WITH TRANSACTIONS
  // ========================================

  /**
   * Register a member in a camporee with insurance validation
   * Uses Prisma transactions to ensure data integrity
   * @param camporeeId - The local_camporee_id
   * @param dto - Register member DTO
   * @param actorId - Authenticated director performing the registration
   * @param authorization - Resolved authorization snapshot for the request
   */
  async registerMember(
    camporeeId: number,
    dto: RegisterMemberDto,
    actorId: string,
    authorization: AuthorizationSnapshot,
  ) {
    void actorId;
    const activeGrant = this.resolveActiveClubGrant(authorization);
    if (activeGrant.role_name !== ClubRole.DIRECTOR) {
      throw new AppForbiddenException(
        ErrorCode.CAMPOREE_ACTIVE_SECTION_REQUIRED,
      );
    }

    // Con órdenes de pago habilitadas en el LF del camporee, el register
    // directo queda bloqueado: los miembros nacen del approve de la orden
    // (decisión 8: ningún camporee gratis, sin free path).
    const camporeeForFlag = await this.prisma.local_camporees.findUnique({
      where: { local_camporee_id: camporeeId },
      select: { local_field_id: true },
    });
    if (
      typeof camporeeForFlag?.local_field_id === 'number' &&
      (await this.fieldPaymentOrdersFlag.isEnabledForLocalField(
        camporeeForFlag.local_field_id,
      ))
    ) {
      throw new AppConflictException(
        ErrorCode.FIELD_PAYMENT_ORDER_LEGACY_DISABLED,
      );
    }

    let isLate = false;
    let camporeeLocalFieldId: number | null = null;
    let camporeeName: string | null = null;

    const member = await this.prisma.$transaction(async (tx) => {
      await this.lockLocalCamporeeRegistrationGate(tx, camporeeId, activeGrant);
      const { camporee, section } =
        await this.loadActiveSectionRegistrationContext(
          tx,
          camporeeId,
          activeGrant,
        );

      const lockedEnrollments = await this.lockParticipantSectionEnrollment(
        tx,
        camporeeId,
        section.club_section_id,
      );
      if (lockedEnrollments.length !== 1) {
        throw new AppUnprocessableEntityException(
          ErrorCode.CAMPOREE_SECTION_REGISTRATION_REQUIRED,
        );
      }

      // Match post-registration's global order: FK parent user -> every
      // assignment -> users_pr. The parent lock waits for in-flight FK inserts
      // and blocks new ones, so the following assignment lock closes the set.
      const lockedUsers = await this.lockParticipantUser(tx, dto.user_id);
      if (lockedUsers.length !== 1) {
        throw new AppBadRequestException(ErrorCode.CAMPOREE_USER_NOT_FOUND);
      }
      const lockedAssignments = await this.lockParticipantAssignments(
        tx,
        dto.user_id,
      );
      const lockedProfiles = await this.lockParticipantProfile(tx, dto.user_id);

      const sectionEnrollment = await tx.camporee_clubs.findUnique({
        where: {
          camporee_club_id: lockedEnrollments[0].camporee_club_id,
        },
        select: {
          camporee_club_id: true,
          camporee_id: true,
          club_section_id: true,
          active: true,
          status: true,
        },
      });

      if (
        !sectionEnrollment ||
        sectionEnrollment.camporee_id !== camporeeId ||
        sectionEnrollment.club_section_id !== section.club_section_id ||
        !sectionEnrollment.active ||
        !['registered', 'approved'].includes(sectionEnrollment.status)
      ) {
        throw new AppUnprocessableEntityException(
          ErrorCode.CAMPOREE_SECTION_REGISTRATION_REQUIRED,
        );
      }

      isLate = this.camporeeLifecyclePolicy.isAfterDeadline(
        camporee.member_registration_deadline,
      );
      camporeeLocalFieldId = camporee.local_field_id;
      camporeeName = camporee.name;

      // Validate the target user and resolve its current active club assignment
      // using the same persisted-context-first rule as AuthorizationContextService.
      const user = await tx.users.findUnique({
        where: { user_id: dto.user_id },
        select: {
          user_id: true,
          users_pr: {
            select: {
              user_pr_id: true,
              active_club_assignment_id: true,
            },
          },
        },
      });

      if (!user) {
        throw new AppBadRequestException(ErrorCode.CAMPOREE_USER_NOT_FOUND);
      }

      const lockedProfileId = lockedProfiles[0]?.user_pr_id ?? null;
      if (
        lockedProfiles.length > 1 ||
        (user.users_pr?.user_pr_id ?? null) !== lockedProfileId
      ) {
        throw new AppUnprocessableEntityException(
          ErrorCode.CAMPOREE_MEMBER_OUTSIDE_ACTIVE_SECTION,
        );
      }

      const persistedAssignmentId =
        user.users_pr?.active_club_assignment_id ?? null;
      const targetAssignmentSelect = {
        assignment_id: true,
        club_section_id: true,
        active: true,
        status: true,
      } as const;

      const currentAssignments = await tx.club_role_assignments.findMany({
        where: { user_id: dto.user_id },
        orderBy: CANONICAL_CLUB_ASSIGNMENT_ORDER,
        select: targetAssignmentSelect,
      });

      const lockedAssignmentIds = lockedAssignments
        .map(({ assignment_id }) => assignment_id)
        .sort();
      const currentAssignmentIds = currentAssignments
        .map(({ assignment_id }) => assignment_id)
        .sort();
      if (
        lockedAssignmentIds.length !== currentAssignmentIds.length ||
        lockedAssignmentIds.some(
          (assignmentId, index) => assignmentId !== currentAssignmentIds[index],
        )
      ) {
        throw new AppUnprocessableEntityException(
          ErrorCode.CAMPOREE_MEMBER_OUTSIDE_ACTIVE_SECTION,
        );
      }

      const targetAssignments = currentAssignments.filter(
        (assignment) =>
          assignment.active &&
          assignment.status === 'active' &&
          assignment.club_section_id !== null,
      );

      const targetAssignment =
        targetAssignments.find(
          ({ assignment_id }) => assignment_id === persistedAssignmentId,
        ) ??
        targetAssignments[0] ??
        null;

      if (targetAssignment?.club_section_id !== section.club_section_id) {
        throw new AppUnprocessableEntityException(
          ErrorCode.CAMPOREE_MEMBER_OUTSIDE_ACTIVE_SECTION,
        );
      }

      // Existing duplicate and insurance validations intentionally remain after
      // the contextual section gate.
      const existingRegistration = await tx.camporee_members.findFirst({
        where: {
          camporee_id: camporeeId,
          user_id: dto.user_id,
          active: true,
        },
      });

      if (existingRegistration) {
        throw new AppBadRequestException(
          ErrorCode.CAMPOREE_MEMBER_ALREADY_REGISTERED,
        );
      }

      if (!dto.insurance_id) {
        throw new AppBadRequestException(ErrorCode.CAMPOREE_INSURANCE_REQUIRED);
      }

      const insurance = await tx.member_insurances.findUnique({
        where: { insurance_id: dto.insurance_id },
      });

      // Validate insurance exists
      if (!insurance) {
        throw new AppBadRequestException(
          ErrorCode.CAMPOREE_INSURANCE_NOT_FOUND,
        );
      }

      // Validate insurance belongs to the user
      if (insurance.user_id !== dto.user_id) {
        throw new AppBadRequestException(
          ErrorCode.CAMPOREE_INSURANCE_NOT_OWNER,
        );
      }

      // Validate insurance type is eligible for camporees
      if (
        !CamporeesService.isEligibleCamporeeInsuranceType(
          insurance.insurance_type,
        )
      ) {
        throw new AppBadRequestException(
          ErrorCode.CAMPOREE_INSURANCE_TYPE_INVALID,
        );
      }

      // Validate insurance is not expired before camporee ends
      if (insurance.end_date < camporee.end_date) {
        throw new AppBadRequestException(ErrorCode.CAMPOREE_INSURANCE_EXPIRED);
      }

      // Validate insurance is active
      if (!insurance.active) {
        throw new AppBadRequestException(
          ErrorCode.CAMPOREE_INSURANCE_NOT_ACTIVE,
        );
      }

      const member = await tx.camporee_members.create({
        data: {
          camporee_club_id: sectionEnrollment.camporee_club_id,
          camporee_id: camporeeId,
          camporee_type: 'local',
          user_id: dto.user_id,
          club_name: section.clubs.name,
          insurance_verified: true,
          insurance_id: dto.insurance_id,
          status: isLate ? 'pending_approval' : 'registered',
          active: true,
        },
        include: {
          users: {
            select: {
              user_id: true,
              name: true,
              paternal_last_name: true,
              maternal_last_name: true,
              email: true,
              user_image: true,
            },
          },
          insurance: {
            select: {
              insurance_id: true,
              insurance_type: true,
              policy_number: true,
              provider: true,
              start_date: true,
              end_date: true,
            },
          },
        },
      });

      return member;
    });

    if (isLate && camporeeLocalFieldId) {
      setImmediate(() => {
        void this.notificationsService.sendToGlobalRole(
          [GlobalRole.DIRECTOR_LF, GlobalRole.ASSISTANT_LF],
          'Inscripción tardía por revisar',
          `Un miembro se inscribió fuera de plazo al camporee y necesita revisión`,
          { camporeeId: String(camporeeId), type: 'member_enrollment' },
          camporeeLocalFieldId ?? undefined,
          'camporees:late_enrollment',
        );
      });
    }

    try {
      await this.achievementsService.emitEvent({
        userId: dto.user_id,
        eventType: 'camporee.participated',
        payload: {
          camporee_id: camporeeId,
          camporee_name: camporeeName,
        },
      });
    } catch (error) {
      this.logger.warn(
        `Failed to emit achievement event: ${(error as Error).message}`,
      );
    }

    return this.applySignedPrivateUrls(member);
  }

  /**
   * Get all members registered for a camporee (paginated)
   * @param camporeeId - The local_camporee_id
   * @param status - Optional status filter. Defaults to excluding pending_approval
   * @param pagination - Pagination parameters (page, limit). Default: page=1, limit=50
   */
  async getMembers(
    camporeeId: number,
    status?: string,
    pagination?: CamporeeMembersListQueryDto,
  ): Promise<PaginatedResult<any>> {
    // Validate camporee exists
    await this.findOne(camporeeId);

    const page = pagination?.page ?? 1;
    const limit = pagination?.limit ?? 50;
    const skip = (page - 1) * limit;

    const where = {
      camporee_id: camporeeId,
      active: true,
      ...(status ? { status } : { status: { not: 'pending_approval' } }),
    };

    const include = {
      users: {
        select: {
          user_id: true,
          name: true,
          paternal_last_name: true,
          maternal_last_name: true,
          email: true,
          user_image: true,
          birthday: true,
        },
      },
      insurance: {
        select: {
          insurance_id: true,
          insurance_type: true,
          policy_number: true,
          provider: true,
          start_date: true,
          end_date: true,
        },
      },
    };

    const [members, total] = await this.prisma.$transaction([
      this.prisma.camporee_members.findMany({
        where,
        include,
        orderBy: { created_at: 'asc' },
        skip,
        take: limit,
      }),
      this.prisma.camporee_members.count({ where }),
    ]);

    const data = await Promise.all(
      members.map((member) =>
        PROFILE_URL_LIMITER(() => this.applySignedPrivateUrls(member)),
      ),
    );

    const paginationDto = Object.assign(new CamporeeMembersListQueryDto(), {
      page,
      limit,
    });
    return createPaginatedResult(data, total, paginationDto);
  }

  /**
   * Remove a member from a camporee (soft delete)
   * @param camporeeId - The local_camporee_id
   * @param userId - The user_id to remove
   */
  async removeMember(camporeeId: number, userId: string) {
    // Validate camporee exists
    await this.findOne(camporeeId);

    // Find the registration
    const registration = await this.prisma.camporee_members.findFirst({
      where: {
        camporee_id: camporeeId,
        user_id: userId,
        active: true,
      },
    });

    if (!registration) {
      throw new AppNotFoundException(ErrorCode.CAMPOREE_MEMBER_NOT_FOUND, {
        id: userId,
      });
    }

    // Soft delete the registration
    return await this.prisma.camporee_members.update({
      where: {
        camporee_member_id: registration.camporee_member_id,
      },
      data: {
        active: false,
        modified_at: new Date(),
      },
    });
  }

  private async countActiveEnrolledClubSections(where: {
    camporee_id?: number;
    union_camporee_id?: number;
  }): Promise<number> {
    return this.prisma.camporee_clubs.count({
      where: {
        ...where,
        active: true,
        club_section_id: { not: null },
        status: { in: ['registered', 'approved'] },
      },
    });
  }

  private async countActiveScoringArtifacts(where: {
    local_camporee_id?: number;
    union_camporee_id?: number;
  }): Promise<number> {
    const [results, assignments] = await Promise.all([
      this.prisma.camporee_event_section_results.count({
        where: {
          active: true,
          camporee_event: { ...where, active: true },
        },
      }),
      this.prisma.camporee_event_judge_assignments.count({
        where: {
          active: true,
          camporee_event: { ...where, active: true },
        },
      }),
    ]);

    return results + assignments;
  }

  async closeLocalCamporeeClubRegistration(
    camporeeId: number,
    actorUserId: string,
  ) {
    const camporee = await (this.prisma as any).local_camporees.findUnique({
      where: { local_camporee_id: camporeeId },
    });

    if (!camporee) {
      throw new AppNotFoundException(ErrorCode.CAMPOREE_NOT_FOUND, {
        id: camporeeId,
      });
    }
    if (!camporee.active) {
      throw new AppBadRequestException(ErrorCode.CAMPOREE_NOT_ACTIVE);
    }
    if (camporee.club_registration_closed_at) {
      throw new AppBadRequestException(
        ErrorCode.CAMPOREE_CLUB_REGISTRATION_CLOSED,
      );
    }

    const enrolledCount = await this.countActiveEnrolledClubSections({
      camporee_id: camporeeId,
    });
    if (enrolledCount === 0) {
      throw new AppBadRequestException(
        ErrorCode.CAMPOREE_CLUB_REGISTRATION_NO_ENROLLED_CLUBS,
      );
    }

    return (this.prisma as any).local_camporees.update({
      where: { local_camporee_id: camporeeId },
      data: {
        club_registration_closed_at: new Date(),
        club_registration_closed_by: actorUserId,
        modified_at: new Date(),
      },
    });
  }

  async reopenLocalCamporeeClubRegistration(
    camporeeId: number,
    _actorUserId: string,
  ) {
    await this.findOne(camporeeId);
    const scoringArtifacts = await this.countActiveScoringArtifacts({
      local_camporee_id: camporeeId,
    });
    if (scoringArtifacts > 0) {
      throw new AppBadRequestException(
        ErrorCode.CAMPOREE_CLUB_REGISTRATION_REOPEN_BLOCKED,
      );
    }

    return (this.prisma as any).local_camporees.update({
      where: { local_camporee_id: camporeeId },
      data: {
        club_registration_closed_at: null,
        club_registration_closed_by: null,
        modified_at: new Date(),
      },
    });
  }

  async closeUnionCamporeeClubRegistration(
    camporeeId: number,
    actorUserId: string,
  ) {
    const camporee = await (this.prisma as any).union_camporees.findUnique({
      where: { union_camporee_id: camporeeId },
    });

    if (!camporee) {
      throw new AppNotFoundException(
        ErrorCode.CAMPOREE_UNION_CAMPOREE_NOT_FOUND,
        { id: camporeeId },
      );
    }
    if (!camporee.active) {
      throw new AppBadRequestException(ErrorCode.CAMPOREE_NOT_ACTIVE);
    }
    if (camporee.club_registration_closed_at) {
      throw new AppBadRequestException(
        ErrorCode.CAMPOREE_CLUB_REGISTRATION_CLOSED,
      );
    }

    const enrolledCount = await this.countActiveEnrolledClubSections({
      union_camporee_id: camporeeId,
    });
    if (enrolledCount === 0) {
      throw new AppBadRequestException(
        ErrorCode.CAMPOREE_CLUB_REGISTRATION_NO_ENROLLED_CLUBS,
      );
    }

    return (this.prisma as any).union_camporees.update({
      where: { union_camporee_id: camporeeId },
      data: {
        club_registration_closed_at: new Date(),
        club_registration_closed_by: actorUserId,
        modified_at: new Date(),
      },
    });
  }

  async reopenUnionCamporeeClubRegistration(
    camporeeId: number,
    _actorUserId: string,
  ) {
    await this.findOneUnion(camporeeId);
    const scoringArtifacts = await this.countActiveScoringArtifacts({
      union_camporee_id: camporeeId,
    });
    if (scoringArtifacts > 0) {
      throw new AppBadRequestException(
        ErrorCode.CAMPOREE_CLUB_REGISTRATION_REOPEN_BLOCKED,
      );
    }

    return (this.prisma as any).union_camporees.update({
      where: { union_camporee_id: camporeeId },
      data: {
        club_registration_closed_at: null,
        club_registration_closed_by: null,
        modified_at: new Date(),
      },
    });
  }

  // ========================================
  // CLUB ENROLLMENT
  // ========================================

  /**
   * Enroll a club section in a camporee
   * @param camporeeId - The local_camporee_id
   * @param dto - Enroll club DTO
   * @param registeredBy - User ID performing the enrollment
   */
  async enrollClub(
    camporeeId: number,
    dto: EnrollClubDto,
    registeredBy: string,
    authorization: AuthorizationSnapshot,
  ) {
    let isLate = false;
    let camporeeLocalFieldId: number | null = null;

    const enrollment = this.prisma.$transaction(async (tx) => {
      await this.lockLegacyCamporeeScope(tx, camporeeId, 'local');
      const lockedClubTypeId = await this.lockLegacySectionAndClub(
        tx,
        dto.club_section_id,
      );
      await this.lockEligibleClubType(tx, lockedClubTypeId);

      // 1. Validate camporee exists and is active
      const camporee = await tx.local_camporees.findUnique({
        where: { local_camporee_id: camporeeId },
        include: {
          local_fields: { select: { union_id: true } },
        },
      });

      if (!camporee) {
        throw new AppNotFoundException(ErrorCode.CAMPOREE_NOT_FOUND, {
          id: camporeeId,
        });
      }

      if (!camporee.active) {
        throw new AppBadRequestException(ErrorCode.CAMPOREE_NOT_ACTIVE);
      }
      this.assertLegacyEnrollmentOrganizer(camporee, authorization);

      const clubRegistrationDisposition =
        this.resolveClubRegistrationDisposition(camporee);
      if (
        clubRegistrationDisposition === 'manually_frozen' ||
        clubRegistrationDisposition === 'not_open_yet'
      ) {
        throw new AppBadRequestException(
          ErrorCode.CAMPOREE_CLUB_REGISTRATION_CLOSED,
        );
      }

      isLate = clubRegistrationDisposition === 'late_approval_required';
      camporeeLocalFieldId = camporee.local_field_id;

      // 2. Validate club section exists
      const clubSection = await tx.club_sections.findUnique({
        where: { club_section_id: dto.club_section_id },
        include: {
          club_types: {
            select: { club_type_id: true, name: true, active: true },
          },
          clubs: {
            select: {
              club_id: true,
              name: true,
              active: true,
              local_field_id: true,
            },
          },
        },
      });

      if (!clubSection || !clubSection.active || !clubSection.clubs?.active) {
        throw new AppNotFoundException(
          ErrorCode.CAMPOREE_CLUB_SECTION_NOT_FOUND,
          { id: dto.club_section_id },
        );
      }

      if (clubSection.clubs.local_field_id !== camporee.local_field_id) {
        throw new AppForbiddenException(
          ErrorCode.CAMPOREE_LOCAL_FIELD_ACCESS_DENIED,
        );
      }

      if (
        !clubSection.club_types ||
        !clubSection.club_types.active ||
        clubSection.club_type_id !== lockedClubTypeId ||
        clubSection.club_types.club_type_id !== lockedClubTypeId ||
        clubSection.club_types.club_type_id !== clubSection.club_type_id ||
        !this.isClubTypeIncludedInCamporee(clubSection.club_type_id, camporee)
      ) {
        throw new AppBadRequestException(
          ErrorCode.CAMPOREE_CLUB_TYPE_NOT_INCLUDED,
        );
      }

      // 3. Check for duplicate enrollment
      const existingEnrollment = await tx.camporee_clubs.findFirst({
        where: {
          camporee_id: camporeeId,
          club_section_id: dto.club_section_id,
          active: true,
        },
      });

      if (existingEnrollment) {
        throw new AppConflictException(
          ErrorCode.CAMPOREE_CLUB_ALREADY_ENROLLED,
        );
      }

      // 4. Create enrollment
      return tx.camporee_clubs.create({
        data: {
          camporee_id: camporeeId,
          camporee_type: 'local',
          club_section_id: clubSection.club_section_id,
          club_id: clubSection.clubs.club_id,
          status: isLate ? 'pending_approval' : 'registered',
          registered_by: registeredBy,
          active: true,
        },
        include: {
          club_sections: {
            include: {
              club_types: { select: { club_type_id: true, name: true } },
              clubs: { select: { club_id: true, name: true } },
            },
          },
          registrar: {
            select: {
              user_id: true,
              name: true,
              paternal_last_name: true,
              maternal_last_name: true,
            },
          },
        },
      });
    });
    const result = await enrollment.catch(async (error) => {
      if (!this.isActiveSectionUniqueConstraintError(error, 'local')) {
        throw error;
      }

      const winner = await this.prisma.camporee_clubs.findFirst({
        where: {
          camporee_id: camporeeId,
          club_section_id: dto.club_section_id,
          active: true,
        },
      });
      if (!winner) {
        throw error;
      }

      throw new AppConflictException(ErrorCode.CAMPOREE_CLUB_ALREADY_ENROLLED);
    });

    if (isLate && camporeeLocalFieldId) {
      setImmediate(() => {
        void this.notificationsService.sendToGlobalRole(
          [GlobalRole.DIRECTOR_LF, GlobalRole.ASSISTANT_LF],
          'Inscripción tardía por revisar',
          `Un club se inscribió fuera de plazo al camporee y necesita revisión`,
          { camporeeId: String(camporeeId), type: 'club_enrollment' },
          camporeeLocalFieldId ?? undefined,
          'camporees:late_enrollment',
        );
      });
    }

    return result;
  }

  /**
   * Get all enrolled clubs for a camporee
   * @param camporeeId - The local_camporee_id
   * @param status - Optional status filter. Defaults to excluding pending_approval
   */
  async getEnrolledClubs(camporeeId: number, status?: string) {
    // Validate camporee exists
    await this.findOne(camporeeId);

    // Safety cap: a single local camporee is not expected to have more than
    // 500 enrolled clubs. Paginate at the controller level if needed.
    return this.prisma.camporee_clubs.findMany({
      where: {
        camporee_id: camporeeId,
        active: true,
        ...(status ? { status } : { status: { not: 'pending_approval' } }),
      },
      include: {
        club_sections: {
          include: {
            club_types: { select: { club_type_id: true, name: true } },
            clubs: { select: { club_id: true, name: true } },
          },
        },
        registrar: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
            maternal_last_name: true,
          },
        },
      },
      orderBy: { created_at: 'asc' },
      take: 500,
    });
  }

  /**
   * Cancel a club enrollment (soft delete)
   * @param camporeeId - The local_camporee_id
   * @param camporeeClubId - The camporee_club_id to cancel
   */
  async cancelClubEnrollment(camporeeId: number, camporeeClubId: number) {
    // Validate camporee exists
    await this.findOne(camporeeId);

    const enrollment = await this.prisma.camporee_clubs.findFirst({
      where: {
        camporee_club_id: camporeeClubId,
        camporee_id: camporeeId,
        active: true,
      },
    });

    if (!enrollment) {
      throw new AppNotFoundException(
        ErrorCode.CAMPOREE_CLUB_ENROLLMENT_NOT_FOUND,
        { id: camporeeClubId },
      );
    }

    return this.prisma.camporee_clubs.update({
      where: { camporee_club_id: camporeeClubId },
      data: {
        active: false,
        status: 'cancelled',
        modified_at: new Date(),
      },
    });
  }

  // ========================================
  // PAYMENTS
  // ========================================

  /**
   * Register a payment for a camporee member
   * @param camporeeId - The local_camporee_id
   * @param memberId - The camporee_member_id
   * @param dto - Create payment DTO
   * @param registeredBy - User ID performing the registration
   */
  async createPayment(
    camporeeId: number,
    memberId: number,
    dto: CreatePaymentDto,
    registeredBy: string,
  ) {
    let isLate = false;
    let camporeeLocalFieldId: number | null = null;

    const result = await this.prisma.$transaction(async (tx) => {
      // 1. Validate camporee exists
      const camporee = await tx.local_camporees.findUnique({
        where: { local_camporee_id: camporeeId },
      });

      if (!camporee) {
        throw new AppNotFoundException(ErrorCode.CAMPOREE_NOT_FOUND, {
          id: camporeeId,
        });
      }

      isLate = this.camporeeLifecyclePolicy.isAfterDeadline(
        camporee.payment_deadline,
      );
      camporeeLocalFieldId = camporee.local_field_id;

      // 2. Validate member is registered in this camporee
      const member = await tx.camporee_members.findFirst({
        where: {
          camporee_member_id: memberId,
          camporee_id: camporeeId,
          active: true,
        },
      });

      if (!member) {
        throw new AppNotFoundException(ErrorCode.CAMPOREE_MEMBER_NOT_FOUND, {
          id: memberId,
        });
      }

      // 3. Create payment
      return tx.camporee_payments.create({
        data: {
          camporee_member_id: memberId,
          amount: dto.amount,
          payment_type: dto.payment_type,
          reference: dto.reference,
          notes: dto.notes,
          registered_by: registeredBy,
          paid_at: new Date(dto.paid_at),
          status: isLate ? 'pending_approval' : 'registered',
        },
        include: {
          camporee_member: {
            select: {
              camporee_member_id: true,
              camporee_id: true,
              user_id: true,
              users: {
                select: {
                  name: true,
                  paternal_last_name: true,
                  maternal_last_name: true,
                },
              },
            },
          },
          registrar: {
            select: {
              user_id: true,
              name: true,
              paternal_last_name: true,
              maternal_last_name: true,
            },
          },
        },
      });
    });

    if (isLate && camporeeLocalFieldId) {
      setImmediate(() => {
        void this.notificationsService.sendToGlobalRole(
          [GlobalRole.DIRECTOR_LF, GlobalRole.ASSISTANT_LF],
          'Pago tardío por revisar',
          `Se registró un pago fuera de plazo y necesita revisión`,
          { camporeeId: String(camporeeId), type: 'payment' },
          camporeeLocalFieldId ?? undefined,
          'camporees:late_payment',
        );
      });
    }

    return result;
  }

  /**
   * Get all payments for a specific camporee member
   * @param camporeeId - The local_camporee_id
   * @param memberId - The camporee_member_id
   * @param status - Optional status filter. Defaults to excluding pending_approval
   */
  async getMemberPayments(
    camporeeId: number,
    memberId: number,
    status?: string,
  ) {
    // Validate camporee exists
    await this.findOne(camporeeId);

    // Validate member belongs to this camporee
    const member = await this.prisma.camporee_members.findFirst({
      where: {
        camporee_member_id: memberId,
        camporee_id: camporeeId,
      },
    });

    if (!member) {
      throw new AppNotFoundException(ErrorCode.CAMPOREE_MEMBER_NOT_FOUND, {
        id: memberId,
      });
    }

    // Safety cap: a single member is unlikely to have more than 200 payments.
    return this.prisma.camporee_payments.findMany({
      where: {
        camporee_member_id: memberId,
        ...(status ? { status } : { status: { not: 'pending_approval' } }),
      },
      include: {
        camporee_member: {
          select: {
            camporee_member_id: true,
            camporee_id: true,
            user_id: true,
          },
        },
        registrar: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
            maternal_last_name: true,
          },
        },
      },
      orderBy: { paid_at: 'desc' },
      take: 200,
    });
  }

  /**
   * Get all payments for a camporee (summary)
   * @param camporeeId - The local_camporee_id
   * @param status - Optional status filter. Defaults to excluding pending_approval
   */
  async getCamporeePayments(camporeeId: number, status?: string) {
    await this.findOne(camporeeId);
    return this.listCamporeePaymentsByMembers(
      await this.listCamporeeMemberIds({ camporeeId }),
      status,
    );
  }

  private async listCamporeeMemberIds(where: {
    camporeeId?: number;
    unionCamporeeId?: number;
  }): Promise<number[]> {
    const members = await this.prisma.camporee_members.findMany({
      where: {
        ...(where.camporeeId !== undefined
          ? { camporee_id: where.camporeeId }
          : { union_camporee_id: where.unionCamporeeId }),
      },
      select: { camporee_member_id: true },
    });
    return members.map((member) => member.camporee_member_id);
  }

  private async listCamporeePaymentsByMembers(
    memberIds: number[],
    status?: string,
  ) {
    if (memberIds.length === 0) {
      return [];
    }

    // Safety cap: 5 000 covers ~1 000 members × 5 installments.
    return this.prisma.camporee_payments.findMany({
      where: {
        camporee_member_id: { in: memberIds },
        ...(status ? { status } : { status: { not: 'pending_approval' } }),
      },
      include: {
        camporee_member: {
          select: {
            camporee_member_id: true,
            camporee_id: true,
            user_id: true,
            club_name: true,
            users: {
              select: {
                name: true,
                paternal_last_name: true,
                maternal_last_name: true,
              },
            },
          },
        },
        registrar: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
            maternal_last_name: true,
          },
        },
      },
      orderBy: { paid_at: 'desc' },
      take: 5000,
    });
  }

  /**
   * Update an existing payment
   * @param paymentId - The camporee_payment_id (UUID)
   * @param dto - Update payment DTO
   */
  async updatePayment(paymentId: string, dto: UpdatePaymentDto) {
    const payment = await this.prisma.camporee_payments.findUnique({
      where: { camporee_payment_id: paymentId },
    });

    if (!payment) {
      throw new AppNotFoundException(ErrorCode.CAMPOREE_PAYMENT_NOT_FOUND, {
        id: paymentId,
      });
    }

    const updateData: Record<string, any> = {};

    if (dto.amount !== undefined) updateData.amount = dto.amount;
    if (dto.payment_type !== undefined)
      updateData.payment_type = dto.payment_type;
    if (dto.reference !== undefined) updateData.reference = dto.reference;
    if (dto.notes !== undefined) updateData.notes = dto.notes;
    if (dto.paid_at !== undefined) updateData.paid_at = new Date(dto.paid_at);

    return this.prisma.camporee_payments.update({
      where: { camporee_payment_id: paymentId },
      data: updateData,
      include: {
        camporee_member: {
          select: {
            camporee_member_id: true,
            user_id: true,
            users: {
              select: {
                name: true,
                paternal_last_name: true,
                maternal_last_name: true,
              },
            },
          },
        },
        registrar: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
            maternal_last_name: true,
          },
        },
      },
    });
  }

  // ========================================
  // PAYMENT VOUCHERS (R2-backed receipt files)
  // ========================================

  private static readonly VOUCHER_MAX_BYTES = 10 * 1024 * 1024; // 10MB
  private static readonly VOUCHER_ALLOWED_MIMES = [
    'image/jpeg',
    'image/png',
    'image/webp',
    'application/pdf',
  ];

  /**
   * Resolve the safe file extension from a multer file's mimetype.
   * Never trust originalname for extension derivation (security).
   */
  private extensionFromVoucherMime(mime: string): string {
    switch (mime) {
      case 'image/jpeg':
        return 'jpg';
      case 'image/png':
        return 'png';
      case 'image/webp':
        return 'webp';
      case 'application/pdf':
        return 'pdf';
      default:
        // Should be unreachable — caller validates the mimetype first.
        throw new AppBadRequestException(
          ErrorCode.CAMPOREE_PAYMENT_VOUCHER_MIME_INVALID,
        );
    }
  }

  /**
   * Load a payment scoped to the given camporee. Throws 404 if payment is
   * missing, 400 if the payment does not belong to the camporee. Resolves the
   * payment for both local and union camporees by walking through the member
   * (camporee_members.camporee_id or .union_camporee_id).
   */
  private async loadPaymentInCamporee(
    camporeeId: number,
    paymentId: string,
    opts: { kind: 'local' | 'union' },
  ) {
    const payment = await this.prisma.camporee_payments.findUnique({
      where: { camporee_payment_id: paymentId },
      include: { camporee_member: true },
    });

    if (!payment) {
      throw new AppNotFoundException(ErrorCode.CAMPOREE_PAYMENT_NOT_FOUND, {
        id: paymentId,
      });
    }

    const member = payment.camporee_member;
    const matches =
      opts.kind === 'local'
        ? member.camporee_id === camporeeId
        : member.union_camporee_id === camporeeId;

    if (!matches) {
      throw new AppBadRequestException(
        ErrorCode.CAMPOREE_PAYMENT_SCOPE_MISMATCH,
        { paymentId, camporeeId },
      );
    }

    return payment;
  }

  /**
   * Attach a voucher file (image or PDF) to an existing camporee payment.
   * Replaces any previously stored voucher: the old object is best-effort
   * deleted from R2 after the DB row is updated.
   *
   * @param camporeeId The local_camporee_id this payment must belong to.
   * @param paymentId The camporee_payment_id (UUID).
   * @param file Multer-parsed file (memory storage; buffer required).
   */
  async uploadPaymentVoucher(
    camporeeId: number,
    paymentId: string,
    file: Express.Multer.File,
  ) {
    if (!file) {
      throw new AppBadRequestException(
        ErrorCode.CAMPOREE_PAYMENT_VOUCHER_REQUIRED,
      );
    }

    if (file.size > CamporeesService.VOUCHER_MAX_BYTES) {
      throw new AppBadRequestException(
        ErrorCode.CAMPOREE_PAYMENT_VOUCHER_TOO_LARGE,
      );
    }

    if (!CamporeesService.VOUCHER_ALLOWED_MIMES.includes(file.mimetype)) {
      throw new AppBadRequestException(
        ErrorCode.CAMPOREE_PAYMENT_VOUCHER_MIME_INVALID,
      );
    }

    if (!fileBufferMatchesDeclaredMime(file)) {
      throw new AppBadRequestException(
        ErrorCode.CAMPOREE_PAYMENT_VOUCHER_MIME_INVALID,
      );
    }

    const payment = await this.loadPaymentInCamporee(camporeeId, paymentId, {
      kind: 'local',
    });

    // Build key: camporee-payments/{camporeeId}/{paymentId}/{ts}-{uuid}.{ext}
    // The bucket keyPrefix ('camporee-payments') is prepended by R2 service.
    const ext = this.extensionFromVoucherMime(file.mimetype);
    const objectKey = `${camporeeId}/${paymentId}/${Date.now()}-${randomUUID()}.${ext}`;

    const uploadResult = await this.fileStorage.upload(
      StorageBucketAlias.CAMPOREE_PAYMENT_VOUCHERS,
      objectKey,
      file.buffer,
      { contentType: file.mimetype, overwrite: false },
    );

    const previousVoucherUrl = payment.voucher_url;

    const updated = await this.prisma.camporee_payments.update({
      where: { camporee_payment_id: paymentId },
      data: {
        voucher_url: uploadResult.url,
        voucher_uploaded_at: new Date(),
      },
      include: {
        camporee_member: {
          select: {
            camporee_member_id: true,
            user_id: true,
            users: {
              select: {
                name: true,
                paternal_last_name: true,
                maternal_last_name: true,
              },
            },
          },
        },
        registrar: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
            maternal_last_name: true,
          },
        },
      },
    });

    // Best-effort delete of the prior voucher (no failure propagation).
    if (previousVoucherUrl && previousVoucherUrl !== uploadResult.url) {
      try {
        const prevKey = this.fileStorage.extractKeyFromPublicUrl(
          StorageBucketAlias.CAMPOREE_PAYMENT_VOUCHERS,
          previousVoucherUrl,
        );
        if (prevKey) {
          await this.fileStorage.deleteMany(
            StorageBucketAlias.CAMPOREE_PAYMENT_VOUCHERS,
            [prevKey],
          );
        }
      } catch (err) {
        this.logger.warn(
          `Failed to delete previous voucher for payment=${paymentId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    return updated;
  }

  /**
   * Detach a voucher file from an existing camporee payment.
   * The R2 object is best-effort deleted; failures are logged but do not
   * block the DB update.
   */
  async removePaymentVoucher(camporeeId: number, paymentId: string) {
    const payment = await this.loadPaymentInCamporee(camporeeId, paymentId, {
      kind: 'local',
    });

    if (payment.voucher_url) {
      try {
        const key = this.fileStorage.extractKeyFromPublicUrl(
          StorageBucketAlias.CAMPOREE_PAYMENT_VOUCHERS,
          payment.voucher_url,
        );
        if (key) {
          await this.fileStorage.deleteMany(
            StorageBucketAlias.CAMPOREE_PAYMENT_VOUCHERS,
            [key],
          );
        }
      } catch (err) {
        this.logger.warn(
          `Failed to delete voucher for payment=${paymentId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    return this.prisma.camporee_payments.update({
      where: { camporee_payment_id: paymentId },
      data: {
        voucher_url: null,
        voucher_uploaded_at: null,
      },
      include: {
        camporee_member: {
          select: {
            camporee_member_id: true,
            user_id: true,
            users: {
              select: {
                name: true,
                paternal_last_name: true,
                maternal_last_name: true,
              },
            },
          },
        },
        registrar: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
            maternal_last_name: true,
          },
        },
      },
    });
  }

  // ========================================
  // UNION CAMPOREE ENROLLMENT
  // ========================================

  /**
   * Enroll a club section in a union camporee
   * @param unionCamporeeId - The union_camporee_id
   * @param dto - Enroll club DTO
   * @param registeredBy - User ID performing the enrollment
   */
  async enrollClubToUnion(
    unionCamporeeId: number,
    dto: EnrollClubDto,
    registeredBy: string,
  ) {
    let isLate = false;
    let camporeeUnionId: number | null = null;

    const enrollment = this.prisma.$transaction(async (tx) => {
      await this.lockLegacyCamporeeScope(tx, unionCamporeeId, 'union');
      const lockedClubTypeId = await this.lockLegacySectionAndClub(
        tx,
        dto.club_section_id,
      );
      await this.lockEligibleClubType(tx, lockedClubTypeId);

      // 1. Validate union camporee exists and is active
      const camporee = await tx.union_camporees.findUnique({
        where: { union_camporee_id: unionCamporeeId },
      });

      if (!camporee) {
        throw new AppNotFoundException(
          ErrorCode.CAMPOREE_UNION_CAMPOREE_NOT_FOUND,
          { id: unionCamporeeId },
        );
      }

      if (!camporee.active) {
        throw new AppBadRequestException(ErrorCode.CAMPOREE_NOT_ACTIVE);
      }
      const clubRegistrationDisposition =
        this.resolveClubRegistrationDisposition(camporee);
      if (
        clubRegistrationDisposition === 'manually_frozen' ||
        clubRegistrationDisposition === 'not_open_yet'
      ) {
        throw new AppBadRequestException(
          ErrorCode.CAMPOREE_CLUB_REGISTRATION_CLOSED,
        );
      }

      isLate = clubRegistrationDisposition === 'late_approval_required';
      camporeeUnionId = camporee.union_id;

      // 2. Validate club section exists and get club info
      const clubSection = await tx.club_sections.findUnique({
        where: { club_section_id: dto.club_section_id },
        include: {
          club_types: {
            select: { club_type_id: true, name: true, active: true },
          },
          clubs: {
            select: {
              local_field_id: true,
              club_id: true,
              active: true,
            },
          },
        },
      });

      if (!clubSection || !clubSection.active || !clubSection.clubs?.active) {
        throw new AppNotFoundException(
          ErrorCode.CAMPOREE_CLUB_SECTION_NOT_FOUND,
          { id: dto.club_section_id },
        );
      }

      // 3. Ensure we can determine the club's local field
      if (clubSection.clubs?.local_field_id == null) {
        throw new AppBadRequestException(
          ErrorCode.CAMPOREE_CLUB_LOCAL_FIELD_UNKNOWN,
        );
      }

      if (
        !clubSection.club_types ||
        !clubSection.club_types.active ||
        clubSection.club_type_id !== lockedClubTypeId ||
        clubSection.club_types.club_type_id !== lockedClubTypeId ||
        clubSection.club_types.club_type_id !== clubSection.club_type_id ||
        !this.isClubTypeIncludedInCamporee(clubSection.club_type_id, camporee)
      ) {
        throw new AppBadRequestException(
          ErrorCode.CAMPOREE_CLUB_TYPE_NOT_INCLUDED,
        );
      }

      // 4. Validate that the club's local field participates in this union camporee
      const fieldParticipation = await tx.union_camporee_local_fields.findFirst(
        {
          where: {
            union_camporee_lf_id: unionCamporeeId,
            local_field_id: clubSection.clubs.local_field_id,
            active: true,
          },
        },
      );

      if (!fieldParticipation) {
        throw new AppForbiddenException(
          ErrorCode.CAMPOREE_CLUB_LOCAL_FIELD_NOT_PARTICIPATING,
        );
      }

      // 5. Check for duplicate enrollment
      const existingEnrollment = await tx.camporee_clubs.findFirst({
        where: {
          union_camporee_id: unionCamporeeId,
          club_section_id: dto.club_section_id,
          active: true,
        },
      });

      if (existingEnrollment) {
        throw new AppConflictException(
          ErrorCode.CAMPOREE_CLUB_ALREADY_ENROLLED,
        );
      }

      // 6. Create enrollment
      return tx.camporee_clubs.create({
        data: {
          union_camporee_id: unionCamporeeId,
          camporee_type: 'union',
          club_section_id: dto.club_section_id,
          club_id: clubSection.clubs?.club_id,
          local_field_id: clubSection.clubs?.local_field_id,
          status: isLate ? 'pending_approval' : 'registered',
          registered_by: registeredBy,
          active: true,
        },
        include: {
          club_sections: {
            include: {
              club_types: { select: { club_type_id: true, name: true } },
              clubs: { select: { club_id: true, name: true } },
            },
          },
          registrar: {
            select: {
              user_id: true,
              name: true,
              paternal_last_name: true,
              maternal_last_name: true,
            },
          },
        },
      });
    });
    const result = await enrollment.catch(async (error) => {
      if (!this.isActiveSectionUniqueConstraintError(error, 'union')) {
        throw error;
      }

      const winner = await this.prisma.camporee_clubs.findFirst({
        where: {
          union_camporee_id: unionCamporeeId,
          club_section_id: dto.club_section_id,
          active: true,
        },
      });
      if (!winner) {
        throw error;
      }

      throw new AppConflictException(ErrorCode.CAMPOREE_CLUB_ALREADY_ENROLLED);
    });

    if (isLate && camporeeUnionId) {
      setImmediate(() => {
        void this.notificationsService.sendToGlobalRole(
          [GlobalRole.DIRECTOR_UNION, GlobalRole.ASSISTANT_UNION],
          'Inscripción tardía por revisar',
          'Un club se inscribió fuera de plazo al camporee de unión y necesita revisión',
          { camporeeId: String(unionCamporeeId), type: 'club_enrollment' },
          undefined,
          'camporees:late_enrollment',
          camporeeUnionId ?? undefined,
        );
      });
    }

    return result;
  }

  /**
   * Register a member in a union camporee with insurance validation
   * @param unionCamporeeId - The union_camporee_id
   * @param dto - Register member DTO
   */
  async registerMemberToUnion(unionCamporeeId: number, dto: RegisterMemberDto) {
    // v1.1 opción A: si el LF del club del miembro tiene órdenes de pago
    // activas, el register directo queda bloqueado — los miembros nacen del
    // approve de la orden (mismo criterio que camporees locales).
    const memberAssignments = await this.prisma.club_role_assignments.findMany({
      where: { user_id: dto.user_id, active: true, status: 'active' },
      select: {
        club_sections: {
          select: { clubs: { select: { local_field_id: true } } },
        },
      },
    });
    const memberLocalFieldIds = [
      ...new Set(
        memberAssignments
          .map((row) => row.club_sections?.clubs?.local_field_id)
          .filter((id): id is number => typeof id === 'number'),
      ),
    ];
    for (const localFieldId of memberLocalFieldIds) {
      if (
        await this.fieldPaymentOrdersFlag.isEnabledForLocalField(localFieldId)
      ) {
        throw new AppConflictException(
          ErrorCode.FIELD_PAYMENT_ORDER_LEGACY_DISABLED,
        );
      }
    }

    let isLate = false;
    let camporeeUnionId: number | null = null;
    let camporeeName: string | null = null;

    const member = await this.prisma.$transaction(async (tx) => {
      // 1. Validate union camporee exists
      const camporee = await tx.union_camporees.findUnique({
        where: { union_camporee_id: unionCamporeeId },
      });

      if (!camporee) {
        throw new AppNotFoundException(
          ErrorCode.CAMPOREE_UNION_CAMPOREE_NOT_FOUND,
          { id: unionCamporeeId },
        );
      }

      // Validate camporee is active
      if (!camporee.active) {
        throw new AppBadRequestException(ErrorCode.CAMPOREE_NOT_ACTIVE);
      }

      isLate = this.camporeeLifecyclePolicy.isAfterDeadline(
        camporee.member_registration_deadline,
      );
      camporeeUnionId = camporee.union_id;
      camporeeName = camporee.name;

      // 2. Validate user exists
      const user = await tx.users.findUnique({
        where: { user_id: dto.user_id },
      });

      if (!user) {
        throw new AppBadRequestException(ErrorCode.CAMPOREE_USER_NOT_FOUND);
      }

      // 3. Check for duplicate registration
      const existingRegistration = await tx.camporee_members.findFirst({
        where: {
          union_camporee_id: unionCamporeeId,
          user_id: dto.user_id,
          active: true,
        },
      });

      if (existingRegistration) {
        throw new AppBadRequestException(
          ErrorCode.CAMPOREE_MEMBER_ALREADY_REGISTERED,
        );
      }

      // 4. Insurance is mandatory for every camporee participant.
      if (!dto.insurance_id) {
        throw new AppBadRequestException(ErrorCode.CAMPOREE_INSURANCE_REQUIRED);
      }

      const insurance = await tx.member_insurances.findUnique({
        where: { insurance_id: dto.insurance_id },
      });

      // Validate insurance exists
      if (!insurance) {
        throw new AppBadRequestException(
          ErrorCode.CAMPOREE_INSURANCE_NOT_FOUND,
        );
      }

      // Validate insurance belongs to the user
      if (insurance.user_id !== dto.user_id) {
        throw new AppBadRequestException(
          ErrorCode.CAMPOREE_INSURANCE_NOT_OWNER,
        );
      }

      // Validate insurance type is eligible for camporees
      if (
        !CamporeesService.isEligibleCamporeeInsuranceType(
          insurance.insurance_type,
        )
      ) {
        throw new AppBadRequestException(
          ErrorCode.CAMPOREE_INSURANCE_TYPE_INVALID,
        );
      }

      // Validate insurance is not expired before camporee ends
      if (insurance.end_date < camporee.end_date) {
        throw new AppBadRequestException(ErrorCode.CAMPOREE_INSURANCE_EXPIRED);
      }

      // Validate insurance is active
      if (!insurance.active) {
        throw new AppBadRequestException(
          ErrorCode.CAMPOREE_INSURANCE_NOT_ACTIVE,
        );
      }

      // 5. Create registration in camporee_members
      const member = await tx.camporee_members.create({
        data: {
          union_camporee_id: unionCamporeeId,
          camporee_type: 'union',
          user_id: dto.user_id,
          club_name: dto.club_name,
          insurance_verified: true,
          insurance_id: dto.insurance_id,
          status: isLate ? 'pending_approval' : 'registered',
          active: true,
        },
        include: {
          users: {
            select: {
              user_id: true,
              name: true,
              paternal_last_name: true,
              maternal_last_name: true,
              email: true,
              user_image: true,
            },
          },
          insurance: {
            select: {
              insurance_id: true,
              insurance_type: true,
              policy_number: true,
              provider: true,
              start_date: true,
              end_date: true,
            },
          },
        },
      });

      return member;
    });

    if (isLate && camporeeUnionId) {
      setImmediate(() => {
        void this.notificationsService.sendToGlobalRole(
          [GlobalRole.DIRECTOR_UNION, GlobalRole.ASSISTANT_UNION],
          'Inscripción tardía por revisar',
          'Un miembro se inscribió fuera de plazo al camporee de unión y necesita revisión',
          { camporeeId: String(unionCamporeeId), type: 'member_enrollment' },
          undefined,
          'camporees:late_enrollment',
          camporeeUnionId ?? undefined,
        );
      });
    }

    try {
      await this.achievementsService.emitEvent({
        userId: dto.user_id,
        eventType: 'camporee.participated',
        payload: {
          camporee_id: unionCamporeeId,
          camporee_name: camporeeName,
        },
      });
    } catch (error) {
      this.logger.warn(
        `Failed to emit achievement event: ${(error as Error).message}`,
      );
    }

    return this.applySignedPrivateUrls(member);
  }

  /**
   * Register a payment for a union camporee member
   * @param unionCamporeeId - The union_camporee_id
   * @param memberId - The camporee_member_id
   * @param dto - Create payment DTO
   * @param registeredBy - User ID performing the registration
   */
  async createUnionPayment(
    unionCamporeeId: number,
    memberId: number,
    dto: CreatePaymentDto,
    registeredBy: string,
  ) {
    let isLate = false;
    let camporeeUnionId: number | null = null;

    const result = await this.prisma.$transaction(async (tx) => {
      // 1. Validate union camporee exists
      const camporee = await tx.union_camporees.findUnique({
        where: { union_camporee_id: unionCamporeeId },
      });

      if (!camporee) {
        throw new AppNotFoundException(
          ErrorCode.CAMPOREE_UNION_CAMPOREE_NOT_FOUND,
          { id: unionCamporeeId },
        );
      }

      isLate = this.camporeeLifecyclePolicy.isAfterDeadline(
        camporee.payment_deadline,
      );
      camporeeUnionId = camporee.union_id;

      // 2. Validate member is registered in this union camporee
      const member = await tx.camporee_members.findFirst({
        where: {
          camporee_member_id: memberId,
          union_camporee_id: unionCamporeeId,
          active: true,
        },
      });

      if (!member) {
        throw new AppNotFoundException(ErrorCode.CAMPOREE_MEMBER_NOT_FOUND, {
          id: memberId,
        });
      }

      // 3. Create payment
      return tx.camporee_payments.create({
        data: {
          camporee_member_id: memberId,
          amount: dto.amount,
          payment_type: dto.payment_type,
          reference: dto.reference,
          notes: dto.notes,
          registered_by: registeredBy,
          paid_at: new Date(dto.paid_at),
          status: isLate ? 'pending_approval' : 'registered',
        },
        include: {
          camporee_member: {
            select: {
              camporee_member_id: true,
              user_id: true,
              users: {
                select: {
                  name: true,
                  paternal_last_name: true,
                  maternal_last_name: true,
                },
              },
            },
          },
          registrar: {
            select: {
              user_id: true,
              name: true,
              paternal_last_name: true,
              maternal_last_name: true,
            },
          },
        },
      });
    });

    if (isLate && camporeeUnionId) {
      setImmediate(() => {
        void this.notificationsService.sendToGlobalRole(
          [GlobalRole.DIRECTOR_UNION, GlobalRole.ASSISTANT_UNION],
          'Pago tardío por revisar',
          'Se registró un pago fuera de plazo y necesita revisión',
          { camporeeId: String(unionCamporeeId), type: 'payment' },
          undefined,
          'camporees:late_payment',
          camporeeUnionId ?? undefined,
        );
      });
    }

    return result;
  }

  /**
   * Get all enrolled clubs for a union camporee
   * @param unionCamporeeId - The union_camporee_id
   * @param status - Optional status filter. Defaults to excluding pending_approval
   */
  async getUnionEnrolledClubs(unionCamporeeId: number, status?: string) {
    // Validate union camporee exists
    await this.findOneUnion(unionCamporeeId);

    // Safety cap: a union camporee aggregates multiple local fields.
    // 2 000 covers a large union with many clubs across sections.
    return this.prisma.camporee_clubs.findMany({
      where: {
        union_camporee_id: unionCamporeeId,
        active: true,
        ...(status ? { status } : { status: { not: 'pending_approval' } }),
      },
      include: {
        club_sections: {
          include: {
            club_types: { select: { club_type_id: true, name: true } },
            clubs: { select: { club_id: true, name: true } },
          },
        },
        registrar: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
            maternal_last_name: true,
          },
        },
      },
      orderBy: { created_at: 'asc' },
      take: 2000,
    });
  }

  /**
   * Get all members registered for a union camporee (paginated)
   * @param unionCamporeeId - The union_camporee_id
   * @param status - Optional status filter. Defaults to excluding pending_approval
   * @param pagination - Pagination parameters (page, limit). Default: page=1, limit=100. Max limit: 200
   */
  async getUnionMembers(
    unionCamporeeId: number,
    status?: string,
    pagination?: UnionMembersListQueryDto,
  ): Promise<PaginatedResult<any>> {
    // Validate union camporee exists
    await this.findOneUnion(unionCamporeeId);

    const page = pagination?.page ?? 1;
    const limit = pagination?.limit ?? 100;
    const skip = (page - 1) * limit;

    const where = {
      union_camporee_id: unionCamporeeId,
      active: true,
      ...(status ? { status } : { status: { not: 'pending_approval' } }),
    };

    const include = {
      users: {
        select: {
          user_id: true,
          name: true,
          paternal_last_name: true,
          maternal_last_name: true,
          email: true,
          user_image: true,
          birthday: true,
        },
      },
      insurance: {
        select: {
          insurance_id: true,
          insurance_type: true,
          policy_number: true,
          provider: true,
          start_date: true,
          end_date: true,
        },
      },
    };

    const [members, total] = await this.prisma.$transaction([
      this.prisma.camporee_members.findMany({
        where,
        include,
        orderBy: { created_at: 'asc' },
        skip,
        take: limit,
      }),
      this.prisma.camporee_members.count({ where }),
    ]);

    const data = await Promise.all(
      members.map((member) =>
        PROFILE_URL_LIMITER(() => this.applySignedPrivateUrls(member)),
      ),
    );

    const paginationDto = Object.assign(new UnionMembersListQueryDto(), {
      page,
      limit,
    });
    return createPaginatedResult(data, total, paginationDto);
  }

  /**
   * Get all payments for a union camporee (summary)
   * @param unionCamporeeId - The union_camporee_id
   * @param status - Optional status filter. Defaults to excluding pending_approval
   */
  async getUnionCamporeePayments(unionCamporeeId: number, status?: string) {
    await this.findOneUnion(unionCamporeeId);
    return this.listCamporeePaymentsByMembers(
      await this.listCamporeeMemberIds({ unionCamporeeId }),
      status,
    );
  }

  /**
   * Get all payments for a specific union camporee member
   * @param unionCamporeeId - The union_camporee_id
   * @param memberId - The camporee_member_id
   * @param status - Optional status filter. Defaults to excluding pending_approval
   */
  async getUnionMemberPayments(
    unionCamporeeId: number,
    memberId: number,
    status?: string,
  ) {
    // Validate union camporee exists
    await this.findOneUnion(unionCamporeeId);

    // Validate member belongs to this union camporee
    const member = await this.prisma.camporee_members.findFirst({
      where: {
        camporee_member_id: memberId,
        union_camporee_id: unionCamporeeId,
      },
    });

    if (!member) {
      throw new AppNotFoundException(ErrorCode.CAMPOREE_MEMBER_NOT_FOUND, {
        id: memberId,
      });
    }

    // Safety cap: a single member is unlikely to have more than 200 payments.
    return this.prisma.camporee_payments.findMany({
      where: {
        camporee_member_id: memberId,
        ...(status ? { status } : { status: { not: 'pending_approval' } }),
      },
      include: {
        registrar: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
            maternal_last_name: true,
          },
        },
      },
      orderBy: { paid_at: 'desc' },
      take: 200,
    });
  }

  /**
   * Cancel a club enrollment in a union camporee (soft delete)
   * @param unionCamporeeId - The union_camporee_id
   * @param camporeeClubId - The camporee_club_id to cancel
   */
  async cancelUnionClubEnrollment(
    unionCamporeeId: number,
    camporeeClubId: number,
  ) {
    // Validate union camporee exists
    await this.findOneUnion(unionCamporeeId);

    const enrollment = await this.prisma.camporee_clubs.findFirst({
      where: {
        camporee_club_id: camporeeClubId,
        union_camporee_id: unionCamporeeId,
        active: true,
      },
    });

    if (!enrollment) {
      throw new AppNotFoundException(
        ErrorCode.CAMPOREE_CLUB_ENROLLMENT_NOT_FOUND,
        { id: camporeeClubId },
      );
    }

    return this.prisma.camporee_clubs.update({
      where: { camporee_club_id: camporeeClubId },
      data: {
        active: false,
        status: 'cancelled',
        modified_at: new Date(),
      },
    });
  }

  /**
   * Remove a member from a union camporee (soft delete)
   * @param unionCamporeeId - The union_camporee_id
   * @param userId - The user_id to remove
   */
  async removeUnionMember(unionCamporeeId: number, userId: string) {
    // Validate union camporee exists
    await this.findOneUnion(unionCamporeeId);

    // Find the registration
    const registration = await this.prisma.camporee_members.findFirst({
      where: {
        union_camporee_id: unionCamporeeId,
        user_id: userId,
        active: true,
      },
    });

    if (!registration) {
      throw new AppNotFoundException(ErrorCode.CAMPOREE_MEMBER_NOT_FOUND, {
        id: userId,
      });
    }

    // Soft delete the registration
    return await this.prisma.camporee_members.update({
      where: {
        camporee_member_id: registration.camporee_member_id,
      },
      data: {
        active: false,
        modified_at: new Date(),
      },
    });
  }

  // ========================================
  // LEGACY METHODS (for controller compatibility)
  // ========================================

  /**
   * Legacy method - redirects to registerMember
   * @deprecated Use registerMember instead
   */
  async registerParticipants(
    camporeeId: number,
    dto: RegisterMemberDto,
    actorId: string,
    authorization: AuthorizationSnapshot,
  ) {
    return this.registerMember(camporeeId, dto, actorId, authorization);
  }

  /**
   * Legacy method - delegates to getMembers with pagination
   * @deprecated Use getMembers instead
   */
  async getParticipants(
    camporeeId: number,
    pagination?: CamporeeMembersListQueryDto,
  ): Promise<PaginatedResult<any>> {
    return this.getMembers(camporeeId, undefined, pagination);
  }

  private async applySignedPrivateUrls<T extends Record<string, any>>(
    member: T,
  ): Promise<T> {
    if (!member?.users) return member;

    const userImage =
      typeof member.users.user_image === 'string'
        ? await this.resolvePrivateProfileUrl(member.users.user_image)
        : member.users.user_image;

    return {
      ...member,
      users: {
        ...member.users,
        user_image: userImage,
      },
    };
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
          expiresInSeconds: CamporeesService.PRIVATE_ASSET_URL_TTL_SECONDS,
        },
      );
    } catch (error) {
      this.logger.warn(
        'Failed to generate signed URL for camporee member profile. Returning original value.',
        error,
      );
      return value;
    }
  }

  private applyClubTypeListFilter(
    where: Record<string, unknown>,
    clubTypeId?: number,
  ) {
    if (clubTypeId === undefined) return;

    if (clubTypeId === 1) where.includes_adventurers = true;
    else if (clubTypeId === 2) where.includes_pathfinders = true;
    else if (clubTypeId === 3) where.includes_master_guides = true;
    else where.local_camporee_id = { in: [] };
  }

  private applyCamporeeScope(
    where: Record<string, unknown>,
    authorization?: AuthorizationSnapshot,
  ) {
    const scope = this.resolveCamporeeAccessScope(authorization);
    this.rejectDeniedCamporeeScope(
      scope,
      ErrorCode.CAMPOREE_LOCAL_FIELD_ACCESS_DENIED,
    );
    if (!scope) {
      return;
    }

    if (scope.type === 'local_field') {
      where.local_field_id = scope.id;
      return;
    }

    if (scope.type === 'union') {
      where.local_fields = {
        union_id: scope.id,
      };
      return;
    }

    where.local_fields = {
      unions: {
        division_id: scope.id,
      },
    };
  }

  private resolveActiveClubGrant(
    authorization: AuthorizationSnapshot,
  ): ClubAuthorizationGrant {
    const activeAssignmentId = authorization?.active_assignment?.assignment_id;
    const activeGrant = authorization?.grants?.club_assignments?.find(
      (grant) => grant.assignment_id === activeAssignmentId,
    );

    if (
      !activeAssignmentId ||
      !activeGrant ||
      activeGrant.status !== 'active'
    ) {
      throw new AppForbiddenException(
        ErrorCode.CAMPOREE_ACTIVE_SECTION_REQUIRED,
      );
    }

    return activeGrant;
  }

  private async loadActiveSectionRegistrationContext(
    db: CamporeeRegistrationDb,
    camporeeId: number,
    activeGrant: ClubAuthorizationGrant,
  ) {
    const localFieldId = activeGrant.scope.local_field?.id;
    if (typeof localFieldId !== 'number') {
      throw new AppForbiddenException(
        ErrorCode.CAMPOREE_ACTIVE_SECTION_REQUIRED,
      );
    }

    const camporee = await db.local_camporees.findFirst({
      where: {
        local_camporee_id: camporeeId,
        local_field_id: localFieldId,
      },
      select: {
        local_camporee_id: true,
        local_field_id: true,
        name: true,
        active: true,
        includes_adventurers: true,
        includes_pathfinders: true,
        includes_master_guides: true,
        start_date: true,
        end_date: true,
        club_registration_opens_at: true,
        club_registration_deadline: true,
        club_registration_closed_at: true,
        member_registration_deadline: true,
        payment_deadline: true,
        timezone: true,
        timezone_verified_at: true,
      },
    });

    if (!camporee) {
      throw new AppNotFoundException(ErrorCode.CAMPOREE_NOT_FOUND, {
        id: camporeeId,
      });
    }
    if (!camporee.active) {
      throw new AppBadRequestException(ErrorCode.CAMPOREE_NOT_ACTIVE);
    }

    const section = await db.club_sections.findUnique({
      where: { club_section_id: activeGrant.section.club_section_id },
      select: {
        club_section_id: true,
        active: true,
        club_type_id: true,
        main_club_id: true,
        clubs: {
          select: {
            club_id: true,
            name: true,
            active: true,
            local_field_id: true,
          },
        },
        club_types: {
          select: {
            club_type_id: true,
            name: true,
            active: true,
          },
        },
      },
    });

    if (
      !section ||
      !section.active ||
      !section.clubs ||
      !section.clubs.active ||
      section.main_club_id !== activeGrant.club.club_id ||
      section.clubs.club_id !== activeGrant.club.club_id ||
      section.club_type_id !== activeGrant.section.club_type_id ||
      section.club_types.club_type_id !== activeGrant.section.club_type_id ||
      section.clubs.local_field_id !== localFieldId ||
      section.clubs.local_field_id !== camporee.local_field_id
    ) {
      throw new AppForbiddenException(
        ErrorCode.CAMPOREE_ACTIVE_SECTION_REQUIRED,
      );
    }

    return {
      camporee,
      section: {
        ...section,
        clubs: section.clubs,
      },
    };
  }

  private async lockLocalCamporeeRegistrationGate(
    db: CamporeeRegistrationDb,
    camporeeId: number,
    activeGrant: ClubAuthorizationGrant,
  ): Promise<void> {
    const localFieldId = activeGrant.scope.local_field?.id;
    if (typeof localFieldId !== 'number') {
      throw new AppForbiddenException(
        ErrorCode.CAMPOREE_ACTIVE_SECTION_REQUIRED,
      );
    }

    const lockedRows = await db.$queryRaw<
      Array<{ local_camporee_id: number }>
    >(Prisma.sql`
      SELECT "local_camporee_id"
      FROM "local_camporees"
      WHERE "local_camporee_id" = ${camporeeId}
        AND "local_field_id" = ${localFieldId}
      FOR UPDATE
    `);

    if (lockedRows.length === 0) {
      throw new AppNotFoundException(ErrorCode.CAMPOREE_NOT_FOUND, {
        id: camporeeId,
      });
    }
  }

  private async lockLegacyCamporeeScope(
    db: CamporeeRegistrationDb,
    camporeeId: number,
    camporeeType: 'local' | 'union',
  ): Promise<void> {
    if (camporeeType === 'local') {
      const lockedRows = await db.$queryRaw<
        Array<{ local_camporee_id: number }>
      >(Prisma.sql`
        SELECT camporee."local_camporee_id"
        FROM "local_camporees" AS camporee
        INNER JOIN "local_fields" AS territory
          ON territory."local_field_id" = camporee."local_field_id"
        WHERE camporee."local_camporee_id" = ${camporeeId}
        FOR UPDATE OF camporee, territory
      `);
      if (lockedRows.length === 0) {
        throw new AppNotFoundException(ErrorCode.CAMPOREE_NOT_FOUND, {
          id: camporeeId,
        });
      }
      return;
    }

    const lockedRows = await db.$queryRaw<
      Array<{ union_camporee_id: number }>
    >(Prisma.sql`
      SELECT camporee."union_camporee_id"
      FROM "union_camporees" AS camporee
      INNER JOIN "unions" AS territory
        ON territory."union_id" = camporee."union_id"
      WHERE camporee."union_camporee_id" = ${camporeeId}
      FOR UPDATE OF camporee, territory
    `);
    if (lockedRows.length === 0) {
      throw new AppNotFoundException(
        ErrorCode.CAMPOREE_UNION_CAMPOREE_NOT_FOUND,
        { id: camporeeId },
      );
    }
  }

  private async lockLegacySectionAndClub(
    db: CamporeeRegistrationDb,
    clubSectionId: number,
  ): Promise<number> {
    const lockedSections = await db.$queryRaw<
      Array<{
        club_section_id: number;
        main_club_id: number | null;
        club_type_id: number;
      }>
    >(Prisma.sql`
      SELECT "club_section_id", "main_club_id", "club_type_id"
      FROM "club_sections"
      WHERE "club_section_id" = ${clubSectionId}
      FOR UPDATE
    `);
    const lockedSection = lockedSections[0];
    const mainClubId = lockedSection?.main_club_id;
    if (typeof mainClubId !== 'number') {
      throw new AppNotFoundException(
        ErrorCode.CAMPOREE_CLUB_SECTION_NOT_FOUND,
        { id: clubSectionId },
      );
    }

    const lockedClubs = await db.$queryRaw<Array<{ club_id: number }>>(
      Prisma.sql`
        SELECT "club_id"
        FROM "clubs"
        WHERE "club_id" = ${mainClubId}
        FOR UPDATE
      `,
    );
    if (lockedClubs.length === 0) {
      throw new AppNotFoundException(
        ErrorCode.CAMPOREE_CLUB_SECTION_NOT_FOUND,
        { id: clubSectionId },
      );
    }

    return lockedSection.club_type_id;
  }

  private async lockEligibleClubType(
    db: CamporeeRegistrationDb,
    clubTypeId: number,
  ): Promise<void> {
    // Shared legacy lock order: camporee/territory → section → club → type.
    const lockedClubTypes = await db.$queryRaw<
      Array<{ club_type_id: number; active: boolean }>
    >(Prisma.sql`
      SELECT "club_type_id", "active"
      FROM "club_types"
      WHERE "club_type_id" = ${clubTypeId}
      FOR UPDATE
    `);
    const lockedClubType = lockedClubTypes[0];
    if (
      !lockedClubType ||
      lockedClubType.club_type_id !== clubTypeId ||
      !lockedClubType.active
    ) {
      throw new AppBadRequestException(
        ErrorCode.CAMPOREE_CLUB_TYPE_NOT_INCLUDED,
      );
    }
  }

  private lockParticipantSectionEnrollment(
    db: CamporeeRegistrationDb,
    camporeeId: number,
    clubSectionId: number,
  ) {
    return db.$queryRaw<Array<{ camporee_club_id: number }>>(Prisma.sql`
      SELECT "camporee_club_id"
      FROM "camporee_clubs"
      WHERE "camporee_id" = ${camporeeId}
        AND "club_section_id" = ${clubSectionId}
        AND "active" = true
        AND "status" IN ('registered', 'approved')
      ORDER BY "camporee_club_id" ASC
      FOR UPDATE
    `);
  }

  private lockParticipantProfile(db: CamporeeRegistrationDb, userId: string) {
    return db.$queryRaw<Array<{ user_pr_id: number }>>(Prisma.sql`
      SELECT "user_pr_id"
      FROM "users_pr"
      WHERE "user_id" = ${userId}
      FOR UPDATE
    `);
  }

  private lockParticipantUser(db: CamporeeRegistrationDb, userId: string) {
    return db.$queryRaw<Array<{ user_id: string }>>(Prisma.sql`
      SELECT "user_id"
      FROM "users"
      WHERE "user_id" = ${userId}
      FOR UPDATE
    `);
  }

  private lockParticipantAssignments(
    db: CamporeeRegistrationDb,
    userId: string,
  ) {
    return db.$queryRaw<Array<{ assignment_id: string }>>(Prisma.sql`
      SELECT "assignment_id"
      FROM "club_role_assignments"
      WHERE "user_id" = ${userId}
      ORDER BY "assignment_id" ASC
      FOR UPDATE
    `);
  }

  private findActiveSectionEnrollment(
    db: CamporeeRegistrationDb,
    camporeeId: number,
    clubSectionId: number,
  ) {
    return db.camporee_clubs.findFirst({
      where: {
        camporee_id: camporeeId,
        club_section_id: clubSectionId,
        active: true,
      },
      select: {
        camporee_club_id: true,
        status: true,
        created_at: true,
        registrar: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
            maternal_last_name: true,
          },
        },
      },
    });
  }

  private isLocalActiveSectionUniqueConstraintError(error: unknown): boolean {
    return this.isActiveSectionUniqueConstraintError(error, 'local');
  }

  private isActiveSectionUniqueConstraintError(
    error: unknown,
    camporeeType: 'local' | 'union',
  ): boolean {
    const errorRecord = this.asRecord(error);
    if (errorRecord?.code !== 'P2002') {
      return false;
    }

    const meta = this.asRecord(errorRecord.meta);
    const adapterError = this.asRecord(meta?.driverAdapterError);
    const adapterCause = this.asRecord(adapterError?.cause);
    const directCause = this.asRecord(errorRecord.cause);
    const explicitConstraint = [
      meta?.target,
      meta?.constraint,
      adapterCause?.constraint,
      directCause?.constraint,
    ].find((value) => value !== undefined && value !== null);

    // Prisma 7's pg adapter normally reports { fields: [...] }. Some Prisma
    // paths omit target metadata; those may continue only to the exact-winner
    // lookup in the catch block, which must succeed before a replay is returned.
    if (explicitConstraint === undefined) {
      return true;
    }

    return this.matchesActiveSectionConstraint(
      explicitConstraint,
      camporeeType,
    );
  }

  private matchesActiveSectionConstraint(
    value: unknown,
    camporeeType: 'local' | 'union',
  ): boolean {
    const constraint = this.asRecord(value);
    const index =
      typeof value === 'string'
        ? value
        : typeof constraint?.index === 'string'
          ? constraint.index
          : null;
    if (index !== null) {
      return index === `uq_camporee_clubs_active_${camporeeType}_section`;
    }

    const fields = Array.isArray(value)
      ? value
      : Array.isArray(constraint?.fields)
        ? constraint.fields
        : null;
    if (!fields || !fields.every((field) => typeof field === 'string')) {
      return false;
    }

    const normalizedFields = fields.map((field) => field.replaceAll('"', ''));
    const camporeeField =
      camporeeType === 'local' ? 'camporee_id' : 'union_camporee_id';
    return (
      normalizedFields.length === 2 &&
      normalizedFields.includes(camporeeField) &&
      normalizedFields.includes('club_section_id')
    );
  }

  private asRecord(value: unknown): Record<string, unknown> | null {
    return typeof value === 'object' && value !== null
      ? (value as Record<string, unknown>)
      : null;
  }

  private notifyLateActiveSectionRegistration(
    camporeeId: number,
    localFieldId: number,
  ): void {
    setImmediate(() => {
      void this.notificationsService.sendToGlobalRole(
        [GlobalRole.DIRECTOR_LF, GlobalRole.ASSISTANT_LF],
        'Inscripción tardía por revisar',
        'Un club se inscribió fuera de plazo al camporee y necesita revisión',
        { camporeeId: String(camporeeId), type: 'club_enrollment' },
        localFieldId,
        'camporees:late_enrollment',
      );
    });
  }

  private mapActiveSectionRegistration(input: {
    camporeeId: number;
    activeGrant: ClubAuthorizationGrant;
    section: {
      club_section_id: number;
      active: boolean;
      club_type_id: number;
      main_club_id: number | null;
      clubs: {
        club_id: number;
        name: string;
        active: boolean;
        local_field_id: number;
      };
      club_types: {
        club_type_id: number;
        name: string;
        active: boolean;
      };
    };
    enrollment: {
      camporee_club_id: number;
      status: string;
      created_at: Date;
      registrar: {
        user_id: string;
        name: string | null;
        paternal_last_name: string | null;
        maternal_last_name: string | null;
      } | null;
    } | null;
    disposition: SectionRegistrationDisposition;
    clubTypeIncluded: boolean;
  }): CamporeeSectionRegistrationDto {
    const { activeGrant, enrollment, disposition } = input;
    const director =
      activeGrant.role_name.trim().toLowerCase() === ClubRole.DIRECTOR;
    const canEnrollByDisposition =
      disposition === 'open' || disposition === 'late_approval_required';

    let blockingReason: string | null = null;
    if (enrollment) {
      blockingReason = 'already_enrolled';
    } else if (!director) {
      blockingReason = 'director_role_required';
    } else if (!input.clubTypeIncluded) {
      blockingReason = 'club_type_not_included';
    } else if (!canEnrollByDisposition) {
      blockingReason = disposition;
    }

    const registrar = enrollment?.registrar ?? null;
    const displayName = registrar
      ? [
          registrar.name,
          registrar.paternal_last_name,
          registrar.maternal_last_name,
        ]
          .filter((part): part is string => Boolean(part?.trim()))
          .join(' ')
      : null;

    return {
      camporeeId: input.camporeeId,
      clubId: input.section.clubs.club_id,
      clubName: input.section.clubs.name,
      clubSectionId: input.section.club_section_id,
      sectionName: input.section.club_types.name,
      clubTypeId: input.section.club_type_id,
      clubTypeName: input.section.club_types.name,
      status: enrollment
        ? this.mapSectionRegistrationStatus(enrollment.status)
        : 'not_enrolled',
      disposition,
      canEnroll:
        !enrollment &&
        director &&
        input.clubTypeIncluded &&
        canEnrollByDisposition,
      blockingReason,
      enrollmentId: enrollment?.camporee_club_id ?? null,
      registeredAt: enrollment?.created_at ?? null,
      registeredBy: registrar
        ? {
            userId: registrar.user_id,
            displayName: displayName || registrar.user_id,
          }
        : null,
    };
  }

  private mapSectionRegistrationStatus(
    status: string,
  ): SectionRegistrationStatus {
    const statusMap: Record<string, SectionRegistrationStatus> = {
      registered: 'registered',
      pending_approval: 'pending_approval',
      approved: 'approved',
      rejected: 'rejected',
      cancelled: 'cancelled',
    };

    const mappedStatus = statusMap[status];
    if (!mappedStatus) {
      throw new AppInternalServerErrorException(
        ErrorCode.CAMPOREE_CLUB_ENROLLMENT_STATUS_INVALID,
      );
    }

    return mappedStatus;
  }

  private isClubTypeIncludedInCamporee(
    clubTypeId: number,
    camporee: {
      includes_adventurers: boolean | null;
      includes_pathfinders: boolean | null;
      includes_master_guides: boolean | null;
    },
  ): boolean {
    if (clubTypeId === 1) return camporee.includes_adventurers === true;
    if (clubTypeId === 2) return camporee.includes_pathfinders === true;
    if (clubTypeId === 3) return camporee.includes_master_guides === true;
    return false;
  }

  private assertLegacyEnrollmentOrganizer(
    camporee: {
      local_field_id: number;
      local_fields?: { union_id: number | null } | null;
    },
    authorization: AuthorizationSnapshot,
  ): void {
    const allowed = authorization?.grants?.global_roles?.some((grant) => {
      if (!grant.permissions.includes('camporees:register')) return false;

      const roleName = grant.role_name.toLowerCase();
      if (
        roleName === GlobalRole.ASSISTANT_LF ||
        roleName === GlobalRole.DIRECTOR_LF
      ) {
        return grant.scope.local_field?.id === camporee.local_field_id;
      }

      if (
        roleName === GlobalRole.ASSISTANT_UNION ||
        roleName === GlobalRole.DIRECTOR_UNION
      ) {
        const camporeeUnionId = camporee.local_fields?.union_id;
        return (
          typeof camporeeUnionId === 'number' &&
          grant.scope.union?.id === camporeeUnionId
        );
      }

      return false;
    });

    if (!allowed) {
      throw new AppForbiddenException(
        ErrorCode.CAMPOREE_LOCAL_FIELD_ACCESS_DENIED,
      );
    }
  }

  /**
   * Territorial recorte of the union-camporee listing, exposed so other
   * services (pending counts) apply EXACTLY the same filter as `findAllUnion`.
   */
  buildUnionCamporeeScopeWhere(
    authorization?: AuthorizationSnapshot,
  ): Record<string, unknown> {
    const where: Record<string, unknown> = {};
    this.applyUnionCamporeeScope(where, authorization);
    return where;
  }

  private applyUnionCamporeeScope(
    where: Record<string, unknown>,
    authorization?: AuthorizationSnapshot,
  ) {
    const scope = this.resolveCamporeeAccessScope(authorization);
    this.rejectDeniedCamporeeScope(
      scope,
      ErrorCode.CAMPOREE_UNION_ACCESS_DENIED,
    );
    if (!scope) {
      return;
    }

    if (scope.type === 'union') {
      where.union_id = scope.id;
      return;
    }

    if (scope.type === 'division') {
      where.unions = {
        division_id: scope.id,
      };
      return;
    }

    // local_field scope: show union camporees where the local field participates
    if (scope.type === 'local_field') {
      where.union_camporee_local_fields = {
        some: {
          local_field_id: scope.id,
          active: true,
        },
      };
    }
  }

  private async assertCanManageUnion(
    unionId: number,
    authorization?: AuthorizationSnapshot,
  ) {
    const scope = this.resolveCamporeeAccessScope(authorization);
    this.rejectDeniedCamporeeScope(
      scope,
      ErrorCode.CAMPOREE_UNION_ACCESS_DENIED,
    );
    if (!scope) {
      return;
    }

    if (scope.type === 'union' && scope.id === unionId) {
      return;
    }

    // Division leadership only reads; admin-scope roles with a division scope
    // keep writing their territory.
    if (
      scope.type === 'division' &&
      this.hasGlobalRole(authorization!.grants.global_roles, [
        ...CAMPOREE_TERRITORY_WRITE_ROLES,
      ])
    ) {
      const union = await this.prisma.unions.findUnique({
        where: { union_id: unionId },
        select: { division_id: true },
      });
      if (union?.division_id === scope.id) {
        return;
      }
    }

    throw new AppForbiddenException(ErrorCode.CAMPOREE_UNION_ACCESS_DENIED);
  }

  private async assertCanManageLocalField(
    localFieldId: number,
    authorization?: AuthorizationSnapshot,
  ) {
    const scope = this.resolveCamporeeAccessScope(authorization);
    this.rejectDeniedCamporeeScope(
      scope,
      ErrorCode.CAMPOREE_LOCAL_FIELD_ACCESS_DENIED,
    );
    if (!scope) {
      return;
    }

    if (scope.type === 'local_field' && scope.id === localFieldId) {
      return;
    }

    // Union and division leadership read local camporees of their territory
    // but never create them. Admin-scope roles (admin, assistant-admin) keep
    // writing every camporee of their territory, even with a union or
    // division scope.
    const managesTerritory =
      !!authorization &&
      this.hasGlobalRole(authorization.grants.global_roles, [
        ...CAMPOREE_TERRITORY_WRITE_ROLES,
      ]);
    if (managesTerritory && scope.type === 'union') {
      const localField = await this.prisma.local_fields.findUnique({
        where: { local_field_id: localFieldId },
        select: { union_id: true },
      });
      if (localField?.union_id === scope.id) {
        return;
      }
    }
    if (managesTerritory && scope.type === 'division') {
      const localField = await this.prisma.local_fields.findUnique({
        where: { local_field_id: localFieldId },
        select: { unions: { select: { division_id: true } } },
      });
      if (localField?.unions?.division_id === scope.id) {
        return;
      }
    }

    throw new AppForbiddenException(
      ErrorCode.CAMPOREE_LOCAL_FIELD_ACCESS_DENIED,
    );
  }

  private resolveCamporeeAccessScope(
    authorization?: AuthorizationSnapshot,
  ): CamporeeAccessScope {
    if (!authorization) {
      return null;
    }

    const actor = resolveActorTerritoryScope(authorization);
    if (actor.level === 'all') {
      return null;
    }
    if (actor.level === 'unconfigured') {
      throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
    }
    if (actor.level === 'division') {
      return { type: 'division', id: actor.divisionId };
    }
    if (actor.level === 'union') {
      return { type: 'union', id: actor.unionId };
    }
    if (actor.level === 'local_field') {
      return { type: 'local_field', id: actor.localFieldId };
    }

    const isCoordinator = this.hasGlobalRole(
      authorization.grants.global_roles,
      [
        GlobalRole.COORDINATOR,
        GlobalRole.ZONE_COORDINATOR,
        GlobalRole.GENERAL_COORDINATOR,
      ],
    );

    const activeAssignmentId = authorization.active_assignment.assignment_id;
    const activeGrant = authorization.grants.club_assignments.find(
      (assignment) => assignment.assignment_id === activeAssignmentId,
    );
    const activeLocalFieldId = activeGrant?.scope.local_field?.id;

    if (typeof activeLocalFieldId === 'number') {
      return { type: 'local_field', id: activeLocalFieldId };
    }

    // Camporee stays outside coordinator surface. Do not treat the role as
    // local-field admin, and do not fall through to unrestricted (null).
    if (isCoordinator) {
      return { type: 'denied' };
    }

    return null;
  }

  private rejectDeniedCamporeeScope(
    scope: CamporeeAccessScope,
    deniedCode: ErrorCode,
  ): asserts scope is
    | { type: 'local_field'; id: number }
    | { type: 'union'; id: number }
    | { type: 'division'; id: number }
    | null {
    if (scope?.type === 'denied') {
      throw new AppForbiddenException(deniedCode);
    }
  }

  private hasGlobalRole(
    grants: GlobalAuthorizationGrant[],
    roleNames: string[],
  ) {
    const normalized = new Set(
      roleNames.map((roleName) => roleName.toLowerCase()),
    );
    return grants.some((grant) =>
      normalized.has(grant.role_name.toLowerCase()),
    );
  }

  private lifecycleContextFromDto(
    dto: Partial<
      | CreateCamporeeDto
      | UpdateCamporeeDto
      | CreateUnionCamporeeDto
      | UpdateUnionCamporeeDto
    >,
    existing?: Record<string, unknown>,
  ): CamporeeLifecycleContext {
    for (const field of ['start_date', 'end_date'] as const) {
      const value = dto[field];
      if (typeof value === 'string') {
        this.camporeeLifecyclePolicy.assertDateOnly(value);
      }
    }

    for (const field of [
      'club_registration_opens_at',
      'club_registration_deadline',
      'member_registration_deadline',
      'payment_deadline',
    ] as const) {
      const value = dto[field];
      if (typeof value === 'string') {
        this.camporeeLifecyclePolicy.assertOffsetTimestamp(value);
      }
    }

    const startDate =
      this.calendarDate(dto.start_date ?? existing?.start_date) ?? '1970-01-01';
    const endDate =
      this.calendarDate(dto.end_date ?? existing?.end_date) ?? '9999-12-31';
    return {
      startDate,
      endDate,
      clubRegistrationOpensAt: this.timestamp(
        dto.club_registration_opens_at !== undefined
          ? dto.club_registration_opens_at
          : existing?.club_registration_opens_at,
      ),
      clubRegistrationDeadline: this.timestamp(
        dto.club_registration_deadline ?? existing?.club_registration_deadline,
      ),
      memberRegistrationDeadline: this.timestamp(
        dto.member_registration_deadline ??
          existing?.member_registration_deadline,
      ),
      paymentDeadline: this.timestamp(
        dto.payment_deadline ?? existing?.payment_deadline,
      ),
      clubRegistrationClosedAt: this.timestamp(
        existing?.club_registration_closed_at,
      ),
      timezone:
        dto.timezone ??
        (existing?.timezone as string | undefined) ??
        CamporeesService.DEFAULT_CAMPOREE_TIMEZONE,
      timezoneVerifiedAt: this.timestamp(existing?.timezone_verified_at),
    };
  }

  /** Enrolled = active and not pending/rejected (registered or approved). */
  private static listCounterSelect() {
    const enrolled = {
      where: {
        active: true,
        status: { in: ['registered', 'approved'] },
      },
    };
    return {
      attending_clubs_camporees: enrolled,
      attending_members_camporees: enrolled,
    };
  }

  /**
   * Replaces the Prisma `_count` of list rows with the public counters:
   * enrolled_clubs_count, enrolled_people_count, pending_count (pending clubs
   * + members + payments, same set as GET /camporees/:id/pending) and, for
   * union rows, local_fields_count. Pending counts use one extra grouped
   * query for payments (not reachable through `_count`), never per row.
   */
  private async withListCounters<T extends { _count?: any }>(
    rows: T[],
    key: 'camporee_id' | 'union_camporee_id',
  ): Promise<Array<Omit<T, '_count'> & Record<string, number>>> {
    if (rows.length === 0) {
      return [];
    }
    const idField =
      key === 'camporee_id' ? 'local_camporee_id' : 'union_camporee_id';
    const ids = rows.map((row) => (row as any)[idField] as number);

    const [pendingClubs, pendingMembers, pendingPayments] = await Promise.all([
      this.prisma.camporee_clubs.groupBy({
        by: [key],
        where: {
          [key]: { in: ids },
          status: 'pending_approval',
          active: true,
        },
        _count: { _all: true },
      }),
      this.prisma.camporee_members.groupBy({
        by: [key],
        where: {
          [key]: { in: ids },
          status: 'pending_approval',
          active: true,
        },
        _count: { _all: true },
      }),
      this.prisma.camporee_payments.findMany({
        where: {
          status: 'pending_approval',
          camporee_member: { [key]: { in: ids } },
        },
        select: { camporee_member: { select: { [key]: true } } },
      }),
    ]);

    const pending = new Map<number, number>();
    const add = (id: number | null | undefined, n: number) => {
      if (typeof id === 'number') {
        pending.set(id, (pending.get(id) ?? 0) + n);
      }
    };
    for (const g of [...pendingClubs, ...pendingMembers]) {
      add((g as any)[key], (g as any)._count._all);
    }
    for (const p of pendingPayments) {
      add((p as any).camporee_member?.[key], 1);
    }

    return rows.map((row) => {
      const { _count, ...rest } = row as any;
      return {
        ...rest,
        enrolled_clubs_count: _count?.attending_clubs_camporees ?? 0,
        enrolled_people_count: _count?.attending_members_camporees ?? 0,
        pending_count: pending.get(rest[idField]) ?? 0,
        ...(key === 'union_camporee_id'
          ? { local_fields_count: _count?.union_camporee_local_fields ?? 0 }
          : {}),
      };
    });
  }

  /** Adds the computed lifecycle `phase` to a camporee row (read responses). */
  private withPhase<T extends object>(row: T): T & { phase: CamporeePhase } {
    return {
      ...row,
      phase: this.camporeeLifecyclePolicy.resolve(
        this.lifecycleContextFromDto({}, row as Record<string, unknown>),
      ),
    };
  }

  private resolveClubRegistrationDisposition(
    camporee: Record<string, unknown>,
  ) {
    return this.camporeeLifecyclePolicy.resolveClubRegistrationDisposition(
      this.lifecycleContextFromDto({}, camporee),
    );
  }

  private assertTimezoneInput(timezone: unknown): void {
    if (timezone !== undefined) {
      this.camporeeLifecyclePolicy.assertIanaTimezone(timezone);
    }
  }

  private calendarDate(value: unknown): string | undefined {
    if (typeof value === 'string') {
      return value;
    }
    if (value instanceof Date) {
      return value.toISOString().slice(0, 10);
    }
    return undefined;
  }

  private timestamp(value: unknown): Date | null {
    if (value instanceof Date) {
      return value;
    }
    if (typeof value === 'string') {
      return new Date(value);
    }
    return null;
  }
}
