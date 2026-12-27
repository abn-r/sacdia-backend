import {
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  AppBadRequestException,
  AppConflictException,
  AppException,
  AppForbiddenException,
  AppNotFoundException,
  AppServiceUnavailableException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import {
  AuditLogsService,
  type ListByUserResult,
} from '../audit-logs/audit-logs.service';
import { normalizeEmail } from '../common/utils/normalize-email.util';
import { randomBytes } from 'crypto';
import { Prisma, role_category, user_approval_status } from '@prisma/client';
import { lazyModule } from '../common/utils/lazy-module';
import { TokenBlacklistService } from '../common/services/token-blacklist.service';
import { BetterAuthService } from '../better-auth/better-auth.service';
import {
  createPaginatedResult,
  PaginationDto,
} from '../common/dto/pagination.dto';
import {
  AuthorizationContextService,
  type ResolvedAuthorizationProfile,
} from '../common/services/authorization-context.service';
import {
  getSensitiveUserSubresourcePolicy,
  type SensitiveUserSubresourceFamily,
} from '../common/guards/sensitive-user-subresource-policy';
import {
  FILE_STORAGE_SERVICE,
  StorageBucketAlias,
} from '../common/services/file-storage.service';
import type { FileStorageService } from '../common/services/file-storage.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  accentInsensitiveMatchSql,
  searchTokens,
} from '../common/search/accent-insensitive';
import { CoordinationService } from '../coordination/coordination.service';
import { MemberTerritoryScopeService } from '../common/authorization/member-territory-scope.service';
import {
  accountManageableRoles,
  resolveAllowedTargetRoles,
} from '../common/authorization/user-role-tiers';
import { ROLES_REQUIRING_LOCAL_FIELD } from '../common/authorization/role-sets';
import {
  memberInDivisionWhere,
  memberInLocalFieldWhere,
  memberInUnionWhere,
} from '../common/authorization/actor-territory-scope';
import {
  AdminListUsersQueryDto,
  CreateAdminUserDto,
  CreateAdminUserResponseDto,
  UpdateAdminUserDto,
  UpdateUserApprovalDto,
} from './dto';
import {
  buildFormativeReadModel,
  type CurrentOperationalEnrollmentDto,
  type TrajectoryClassDto,
} from './mappers/formative-read-model.mapper';
import { isDeletedAccountSnapshot } from '../common/utils/deleted-account';
import { REVOKED_DEVICE_HISTORY_MS } from '../guardianships/guardianships.constants';
import { GlobalRole, ClubRole } from '../common/authorization/roles';
import { roleHolderAssignmentWhere } from '../rbac/role-holder-assignment';
import { activePastorDistrictIds } from '../investiture-requests/investiture-pastor-eligibility';
import { businessToday } from '../common/clock/business-today';

// ── Bulk upload types ────────────────────────────────────────────────────────
export type BulkUserRowResult = {
  row: number;
  email: string | null;
  status: 'success' | 'error';
  user_id?: string;
  invite_email_sent?: boolean;
  error_code?: string;
  error_message?: string;
};

export type BulkUsersResult = {
  total: number;
  succeeded: number;
  failed: number;
  results: BulkUserRowResult[];
};

/** assertCreateTerritory's 400s, reported per row by the bulk import. */
const BULK_TERRITORY_INVALID_CODES: ReadonlySet<ErrorCode> = new Set([
  ErrorCode.USER_UNION_INVALID,
  ErrorCode.USER_LOCAL_FIELD_INVALID,
  ErrorCode.USER_LOCAL_FIELD_UNION_MISMATCH,
  ErrorCode.USER_UNION_COUNTRY_MISMATCH,
]);

// ── Scope types ───────────────────────────────────────────────────────────────
type ScopeType = 'ALL' | 'DIVISION' | 'UNION' | 'LOCAL_FIELD' | 'SECTIONS';

interface ActorScope {
  type: ScopeType;
  roles: string[];
  divisionId?: number;
  unionId?: number;
  localFieldId?: number;
  clubSectionIds?: number[];
}

interface ScopeMeta {
  type: ScopeType;
  roles: string[];
  division_id: number | null;
  union_id: number | null;
  local_field_id: number | null;
  club_section_ids: number[] | null;
}

interface AdminUsersListResult<T> {
  data: T[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPreviousPage: boolean;
    scope: ScopeMeta;
  };
}

const adminUserListSelect = Prisma.validator<Prisma.usersSelect>()({
  user_id: true,
  email: true,
  name: true,
  paternal_last_name: true,
  maternal_last_name: true,
  user_image: true,
  active: true,
  access_app: true,
  access_panel: true,
  country_id: true,
  union_id: true,
  local_field_id: true,
  created_at: true,
  countries: {
    select: {
      country_id: true,
      name: true,
    },
  },
  unions: {
    select: {
      union_id: true,
      name: true,
    },
  },
  local_fields: {
    select: {
      local_field_id: true,
      union_id: true,
      name: true,
    },
  },
  users_roles: {
    where: {
      active: true,
      roles: {
        active: true,
        role_category: role_category.GLOBAL,
      },
    },
    select: {
      roles: {
        select: {
          role_name: true,
        },
      },
    },
  },
  club_role_assignments: {
    // Role holders only, the same rule as the role usage count:
    // adminUserListSelectAt sets the dated filter per request. A rejected
    // membership request keeps active=true with status='rejected' (history)
    // and must not read as a role.
    where: {
      active: true,
      status: 'active',
      roles: {
        active: true,
        role_category: role_category.CLUB,
      },
    },
    select: {
      assignment_id: true,
      status: true,
      roles: {
        select: {
          role_name: true,
        },
      },
      club_sections: {
        select: {
          club_types: {
            select: {
              name: true,
            },
          },
          clubs: {
            select: {
              name: true,
            },
          },
        },
      },
    },
  },
  users_pr: {
    select: {
      complete: true,
      profile_picture_complete: true,
      personal_info_complete: true,
      club_selection_complete: true,
    },
  },
  // Latest active operational enrollment: the class the list shows when the
  // person holds no club office.
  enrollments: {
    where: { active: true, record_kind: 'OPERATIONAL' },
    orderBy: { enrollment_date: 'desc' },
    take: 1,
    select: {
      classes: {
        select: {
          name: true,
          asset_code: true,
        },
      },
    },
  },
});

/**
 * List select with the club assignments filtered the way the role usage count
 * filters them: active or pending, not ended, not expired, at `now`.
 */
function adminUserListSelectAt(now: Date) {
  return {
    ...adminUserListSelect,
    club_role_assignments: {
      ...adminUserListSelect.club_role_assignments,
      where: {
        ...roleHolderAssignmentWhere(now),
        roles: {
          active: true,
          role_category: role_category.CLUB,
        },
      },
    },
  } satisfies Prisma.usersSelect;
}

const adminUserDetailSelect = Prisma.validator<Prisma.usersSelect>()({
  ...adminUserListSelect,
  gender: true,
  birthday: true,
  blood: true,
  baptism: true,
  baptism_date: true,
  modified_at: true,
  // Only the provider of each sign-in row: never the password hash or tokens.
  account: { select: { providerId: true } },
  users_roles: {
    where: {
      active: true,
      roles: {
        active: true,
        role_category: role_category.GLOBAL,
      },
    },
    select: {
      role_id: true,
      roles: {
        select: {
          role_name: true,
        },
      },
    },
  },
  users_pr: {
    select: {
      complete: true,
      profile_picture_complete: true,
      personal_info_complete: true,
      club_selection_complete: true,
      date_completed: true,
    },
  },
  enrollments: {
    where: { active: true },
    orderBy: { ecclesiastical_year_id: 'desc' },
    select: {
      enrollment_id: true,
      class_id: true,
      ecclesiastical_year_id: true,
      advanced_status: true,
      active: true,
      enrollment_date: true,
      investiture_status: true,
      investiture_date: true,
      record_kind: true,
      classes: {
        select: {
          name: true,
        },
      },
      ecclesiastical_year: {
        select: {
          start_date: true,
          end_date: true,
        },
      },
    },
  },
  club_role_assignments: {
    // Current assignments only (the admin renders them as the user's roles):
    // rejected/pending requests keep active=true and must be excluded.
    where: { active: true, status: 'active' },
    orderBy: { created_at: 'desc' },
    select: {
      assignment_id: true,
      status: true,
      role_id: true,
      club_section_id: true,
      ecclesiastical_year_id: true,
      start_date: true,
      end_date: true,
      roles: {
        select: {
          role_name: true,
        },
      },
      ecclesiastical_year: {
        select: {
          year_id: true,
          start_date: true,
          end_date: true,
        },
      },
      club_sections: {
        select: {
          club_section_id: true,
          club_type_id: true,
          club_types: {
            select: {
              name: true,
            },
          },
          clubs: {
            select: {
              club_id: true,
              name: true,
              local_field_id: true,
              church_id: true,
              districlub_type_id: true,
              churches: {
                select: {
                  church_id: true,
                  name: true,
                },
              },
              districts: {
                select: {
                  districlub_type_id: true,
                  name: true,
                },
              },
              local_fields: {
                select: {
                  local_field_id: true,
                  name: true,
                  union_id: true,
                },
              },
            },
          },
        },
      },
    },
  },
  emergency_contact: {
    where: { active: true },
    orderBy: { created_at: 'desc' },
    select: {
      emergency_id: true,
      name: true,
      phone: true,
      primary: true,
      relationship_type_id: true,
      relationship_types: {
        select: {
          name: true,
        },
      },
    },
  },
  users_allergies: {
    where: { active: true },
    orderBy: { allergy_id: 'asc' },
    select: {
      allergy_id: true,
      other_text: true,
      allergies: {
        select: {
          name: true,
        },
      },
    },
  },
  users_diseases: {
    where: { active: true },
    orderBy: { disease_id: 'asc' },
    select: {
      disease_id: true,
      diseases: {
        select: {
          name: true,
        },
      },
    },
  },
  users_medicines: {
    where: { active: true },
    orderBy: { medicine_id: 'asc' },
    select: {
      medicine_id: true,
      other_text: true,
      medicines: {
        select: {
          name: true,
        },
      },
    },
  },
});

const adminEnrollmentSelect = Prisma.validator<Prisma.enrollmentsSelect>()({
  enrollment_id: true,
  ecclesiastical_year_id: true,
  class_id: true,
  enrollment_date: true,
  investiture_status: true,
  submitted_for_validation: true,
  submitted_at: true,
  validated_by: true,
  validated_at: true,
  rejection_reason: true,
  investiture_date: true,
  advanced_status: true,
  locked_for_validation: true,
  cross_type_enrollment: true,
  active: true,
  record_kind: true,
  classes: {
    select: {
      name: true,
    },
  },
});

type AdminUserListRecord = Prisma.usersGetPayload<{
  select: typeof adminUserListSelect;
}>;
type AdminUserDetailRecord = Prisma.usersGetPayload<{
  select: typeof adminUserDetailSelect;
}>;
type ClubAssignmentRecord =
  AdminUserDetailRecord['club_role_assignments'][number];

interface SensitiveHealthBlock {
  blood: AdminUserDetailRecord['blood'];
  allergies: Array<{ allergy_id: number; name: string | null }>;
  diseases: Array<{ disease_id: number; name: string | null }>;
  medicines: Array<{ medicine_id: number; name: string | null }>;
}

interface MinimalPostRegistrationBlock {
  complete: boolean;
  profile_picture_complete: boolean;
  personal_info_complete: boolean;
  club_selection_complete: boolean;
  date_completed: Date | null;
}

interface AdminUserListItem {
  user_id: string;
  email: string | null;
  name: string | null;
  paternal_last_name: string | null;
  maternal_last_name: string | null;
  full_name: string;
  is_deleted: boolean;
  user_image: string | null;
  active: boolean;
  access_app: boolean;
  access_panel: boolean;
  country: { country_id: number; name: string } | null;
  union: { union_id: number; name: string } | null;
  local_field: {
    local_field_id: number;
    union_id: number | null;
    name: string;
  } | null;
  roles: string[];
  /** Global (system) roles only; `roles` mixes them with club roles. */
  global_roles: string[];
  /** Latest active operational enrollment, or null. */
  current_class: { name: string; asset_code: string | null } | null;
  club_assignments: Array<{
    assignment_id: string;
    role_name: string;
    /** `active`, or `pending` while the assignment awaits approval. */
    status: string;
    section_name: string | null;
    club_name: string | null;
  }>;
  post_registration: {
    complete: boolean;
    profile_picture_complete: boolean;
    personal_info_complete: boolean;
    club_selection_complete: boolean;
  } | null;
  created_at: Date;
}

/** One guardianship row seen from the dependent (history included). */
export interface AdminGuardianshipAsDependent {
  guardianship_id: string;
  guardian: {
    user_id: string;
    display_name: string;
    email: string | null;
  } | null;
  custodian_club: { club_id: number; name: string } | null;
  external_name: string | null;
  relationship_type_name: string | null;
  is_primary: boolean;
  is_custodian: boolean;
  consent_status: string;
  verification_method: string | null;
  verified_at: Date | null;
  verified_by: { user_id: string; display_name: string } | null;
  evidence_uploaded: boolean;
  is_test_data: boolean;
  created_at: Date;
  revoked_at: Date | null;
  revoked_reason: string | null;
}

export interface AdminGuardianshipAsGuardian {
  guardianship_id: string;
  dependent: {
    user_id: string;
    display_name: string;
    birthday: Date | null;
  };
  relationship_type_name: string | null;
  is_primary: boolean;
  consent_status: string;
}

/**
 * Family block of the user detail. `custodian_club` replaces `guardian` when
 * the club holds a minor. Gated by the sensitive family `guardianship:read`
 * (or the transitional `users:read_detail`).
 */
export interface AdminGuardianshipsBlock {
  as_dependent: AdminGuardianshipAsDependent[];
  as_guardian: AdminGuardianshipAsGuardian[];
  dependent_profile: {
    created_at: Date;
    created_by_user_id: string;
    frozen_at: Date | null;
    purge_after: Date | null;
    /** Majority release (Phase 4). Read-only: no admin edit, no unfreeze. */
    majority_notice_sent_at: Date | null;
    released_at: Date | null;
    release_deadline_at: Date | null;
    release_accepted_at: Date | null;
    release_completed_at: Date | null;
    release_source: string | null;
    /** `majority_release` when frozen by the release; null for a legacy freeze. */
    frozen_reason: string | null;
  } | null;
}

/**
 * Own login and paired phones of a minor (family profiles 3c, FP3-65). Only for
 * readers who pass `canReadSensitiveFamily('guardianship')`: it carries
 * the login handle. `supervision` is derived from what is STORED (a login row +
 * a verified, non-test, non-revoked guardianship, custody included), exactly
 * like the request-time resolver, but it does not look at the age.
 */
export interface AdminFamilyAccessBlock {
  supervision: 'pending_guardian' | 'active' | null;
  supervised_login: {
    status: 'active' | 'pending_guardian' | 'disabled';
    method: 'email' | 'handle';
    login_handle: string | null;
    origin: 'self_registered' | 'guardian_enabled';
    enabled_at: Date | null;
    enabled_by: { user_id: string; display_name: string } | null;
    disabled_at: Date | null;
    disabled_reason: string | null;
    password_set_by: 'guardian' | 'self';
    pending_since: Date | null;
  } | null;
  linked_devices: Array<{
    linked_device_id: string;
    label: string;
    platform: string;
    app_version: string | null;
    status: 'active' | 'revoked';
    paired_by: { user_id: string; display_name: string };
    paired_at: Date;
    last_seen_at: Date | null;
    absolute_expires_at: Date;
    revoked_at: Date | null;
    revoked_reason: string | null;
  }>;
}

interface AdminUserDetail extends AdminUserListItem {
  gender: string | null;
  birthday: Date | null;
  blood: AdminUserDetailRecord['blood'] | null;
  baptism: boolean | null;
  baptism_date: Date | null;
  modified_at: Date;
  current_operational_enrollment: CurrentOperationalEnrollmentDto | null;
  current_cross_type_enrollment: CurrentOperationalEnrollmentDto | null;
  trajectory_classes: TrajectoryClassDto[];
  classes: TrajectoryClassDto[];
  club_assignments: Array<{
    assignment_id: string;
    role_name: string;
    status: string;
    club_name: string | null;
    section_name: string | null;
    district_id: number | null;
    district_name: string | null;
    church_id: number | null;
    church_name: string | null;
    start_date: Date;
    end_date: Date | null;
    ecclesiastical_year: ClubAssignmentRecord['ecclesiastical_year'];
    club: {
      type: 'adventurers' | 'pathfinders' | 'master_guides';
      instance_id: number;
      club: { club_id: number; name: string } | null;
    } | null;
  }>;
  health: SensitiveHealthBlock | null;
  emergency_contacts: AdminUserDetailRecord['emergency_contact'] | null;
  guardianships: AdminGuardianshipsBlock | null;
  family_access: AdminFamilyAccessBlock | null;
  post_registration: MinimalPostRegistrationBlock | null;
  /** True while the admin invitation has not been accepted (R3.15). */
  invitation_pending: boolean;
  /**
   * How the person signs in: `password` (a credential row, the only kind an
   * admin can reset) first, then each social provider (`google`, `apple`).
   * Empty for a profile with no account of its own (a dependent).
   */
  sign_in_methods: string[];
  scope: ScopeMeta;
}

/** `credential` becomes `password`; providers are deduplicated, password first. */
export function toSignInMethods(
  accounts: ReadonlyArray<{ providerId: string }> | null | undefined,
): string[] {
  const providers = new Set((accounts ?? []).map((row) => row.providerId));
  const social = [...providers].filter((p) => p !== 'credential').sort();
  return providers.has('credential') ? ['password', ...social] : social;
}

/** Minimum gap between two invitations for the same user (R3.11). */
const INVITATION_RESEND_COOLDOWN_MS = 60_000;

// NOTE: xlsx 0.18.x is the last Apache-2.0 licensed release available on npm.
// Newer versions are CDN-only. The package has known prototype-pollution advisories
// (SNYK-JS-XLSX-*) — accepted project convention given no viable npm alternative.
// Loaded lazily (first bulk import / template download) to keep it out of the
// boot-time memory footprint (~25-40 MiB RSS).
const loadXlsx = lazyModule(() => require('xlsx') as typeof import('xlsx'));

@Injectable()
export class AdminUsersService {
  private readonly logger = new Logger(AdminUsersService.name);
  private static readonly PRIVATE_ASSET_URL_TTL_SECONDS = 300;

  constructor(
    private readonly prisma: PrismaService,
    private readonly authorizationContext: AuthorizationContextService,
    @Inject(FILE_STORAGE_SERVICE)
    private readonly fileStorage: FileStorageService,
    private readonly betterAuthService: BetterAuthService,
    private readonly coordinationService: CoordinationService,
    private readonly memberScope: MemberTerritoryScopeService,
    private readonly tokenBlacklist: TokenBlacklistService,
    private readonly auditLogs: AuditLogsService,
  ) {}

  async listUsers(
    actorUserId: string,
    query: AdminListUsersQueryDto,
  ): Promise<AdminUsersListResult<AdminUserListItem>> {
    const scope = await this.resolveScope(actorUserId);

    const pagination = new PaginationDto();
    pagination.page = query.page ?? 1;
    pagination.limit = query.limit ?? 20;

    const now = new Date();
    const where = await this.buildListWhere(scope, query, now);
    const orderBy = this.buildListOrderBy(query);

    const [users, total] = await Promise.all([
      this.prisma.users.findMany({
        where,
        orderBy,
        skip: pagination.skip,
        take: pagination.take,
        select: adminUserListSelectAt(now),
      }),
      this.prisma.users.count({ where }),
    ]);

    const data = await Promise.all(users.map((user) => this.toListItem(user)));
    const paginated = createPaginatedResult(data, total, pagination);

    return {
      data: paginated.data,
      meta: {
        ...paginated.meta,
        scope: this.toScopeMeta(scope),
      },
    };
  }

  async getUserById(
    actorUserId: string,
    userId: string,
  ): Promise<AdminUserDetail> {
    const resolvedAuthorization =
      await this.authorizationContext.resolveUserAuthorization(actorUserId);
    const scope = await this.resolveScope(actorUserId, resolvedAuthorization);
    const actorGlobalPermissions = this.getActorGlobalPermissions(
      resolvedAuthorization,
    );

    const filters: Prisma.usersWhereInput[] = [{ user_id: userId }];
    const scopedFilter = await this.buildScopeWhere(scope);
    if (Object.keys(scopedFilter).length > 0) {
      filters.push(scopedFilter);
    }

    const user = await this.prisma.users.findFirst({
      where: { AND: filters },
      select: adminUserDetailSelect,
    });

    if (!user) {
      throw new AppNotFoundException(ErrorCode.ADMIN_USER_NOT_FOUND);
    }

    const activeEcclesiasticalYearId =
      await this.resolveActiveEcclesiasticalYearId();

    const enrollmentCandidates =
      activeEcclesiasticalYearId === null
        ? []
        : await this.prisma.enrollments.findMany({
            where: {
              user_id: user.user_id,
              ecclesiastical_year_id: activeEcclesiasticalYearId,
              active: true,
              record_kind: 'OPERATIONAL',
            },
            orderBy: { enrollment_date: 'desc' },
            select: adminEnrollmentSelect,
          });

    const formativeReadModel = buildFormativeReadModel({
      activeEcclesiasticalYearId,
      enrollments: enrollmentCandidates,
      trajectoryClasses: user.enrollments,
    });

    if (formativeReadModel.conflictEnrollmentIds.length > 0) {
      this.logger.warn({
        event: 'formative_read_model_conflict',
        userId: user.user_id,
        ecclesiasticalYearId: activeEcclesiasticalYearId,
        enrollmentIds: formativeReadModel.conflictEnrollmentIds,
        source: 'admin-user-detail',
      });
    }

    const listItem = await this.toListItem(user);
    const sensitiveBlocks = this.buildSensitiveBlocks(
      user,
      actorGlobalPermissions,
    );
    const guardianships = this.canReadSensitiveFamily(
      actorGlobalPermissions,
      'guardianship',
    )
      ? await this.buildGuardianshipsBlock(user.user_id)
      : null;
    // Same gate as the guardianships block: the handle is as sensitive as the
    // guardian data.
    const familyAccess = this.canReadSensitiveFamily(
      actorGlobalPermissions,
      'guardianship',
    )
      ? await this.buildFamilyAccessBlock(user.user_id)
      : null;

    return {
      ...listItem,
      gender: user.gender,
      birthday: user.birthday,
      blood: sensitiveBlocks.health ? user.blood : null,
      baptism: user.baptism,
      baptism_date: user.baptism_date,
      user_image: listItem.user_image,
      modified_at: user.modified_at,
      current_operational_enrollment:
        formativeReadModel.current_operational_enrollment,
      current_cross_type_enrollment:
        formativeReadModel.current_cross_type_enrollment,
      trajectory_classes: formativeReadModel.trajectory_classes,
      classes: formativeReadModel.classes,
      club_assignments: user.club_role_assignments.map((assignment) => ({
        assignment_id: assignment.assignment_id,
        role_name: assignment.roles.role_name,
        status: assignment.status ?? 'active',
        club_name: assignment.club_sections?.clubs?.name ?? null,
        section_name: assignment.club_sections?.club_types?.name ?? null,
        district_id:
          assignment.club_sections?.clubs?.districlub_type_id ?? null,
        district_name: assignment.club_sections?.clubs?.districts?.name ?? null,
        church_id: assignment.club_sections?.clubs?.church_id ?? null,
        church_name: assignment.club_sections?.clubs?.churches?.name ?? null,
        start_date: assignment.start_date,
        end_date: assignment.end_date,
        ecclesiastical_year: assignment.ecclesiastical_year,
        club: this.resolveClubAssignment(assignment),
      })),
      health: sensitiveBlocks.health,
      emergency_contacts: sensitiveBlocks.emergency_contacts,
      guardianships,
      family_access: familyAccess,
      post_registration: sensitiveBlocks.post_registration,
      // An invitation only makes sense for an active account with an email:
      // minors/dependents have none and a deactivated user must not be invited.
      invitation_pending:
        user.active === true &&
        !!user.email &&
        !(await this.betterAuthService.isAccountActivated(user.user_id)),
      sign_in_methods: toSignInMethods(user.account),
      scope: this.toScopeMeta(scope),
    };
  }

  /**
   * Resends the admin invitation (R3.9-R3.12, R3.14).
   *
   * Order: 404 (target missing or outside the actor scope) -> 403 (the actor
   * cannot create the target's role) -> 400 (no email or deactivated; nothing
   * to invite) -> 409 (already accepted) -> 429
   * (60 s cooldown) -> 503 (email unavailable; BetterAuthService throws before
   * touching the previous token, so it stays valid).
   */
  async resendInvitation(
    actorId: string,
    userId: string,
  ): Promise<{ user_id: string; expires_at: Date }> {
    const targetRecord = await this.assertCanManageUserAccount(actorId, userId);

    // Nothing to invite: no mailbox (minors/dependents) or a deactivated account.
    if (!targetRecord.email || targetRecord.active !== true) {
      throw new AppBadRequestException(
        ErrorCode.ADMIN_USER_INVITATION_NOT_APPLICABLE,
      );
    }

    if (await this.betterAuthService.isAccountActivated(userId)) {
      throw new AppConflictException(
        ErrorCode.ADMIN_USER_INVITATION_ALREADY_ACCEPTED,
      );
    }

    const issuedAt = await this.betterAuthService.getInvitationIssuedAt(userId);
    if (
      issuedAt &&
      Date.now() - issuedAt.getTime() < INVITATION_RESEND_COOLDOWN_MS
    ) {
      throw new AppException(
        ErrorCode.ADMIN_USER_INVITATION_COOLDOWN,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    try {
      const { expiresAt } = await this.betterAuthService.sendInvitation(userId);
      this.logger.log(`Invitation resent: user_id=${userId} actor=${actorId}`);
      return { user_id: userId, expires_at: expiresAt };
    } catch (err) {
      if (err instanceof ServiceUnavailableException) {
        throw new AppServiceUnavailableException(
          ErrorCode.ADMIN_USER_INVITATION_UNAVAILABLE,
        );
      }
      throw err;
    }
  }

  /**
   * Same territorial cut as getUserById, without loading the detail payload.
   * Session list/revoke use this so field staff cannot inspect users outside
   * DIVISION / UNION / LOCAL_FIELD.
   */
  async assertUserInActorScope(
    actorUserId: string,
    userId: string,
  ): Promise<void> {
    const resolvedAuthorization =
      await this.authorizationContext.resolveUserAuthorization(actorUserId);
    const scope = await this.resolveScope(actorUserId, resolvedAuthorization);

    const filters: Prisma.usersWhereInput[] = [{ user_id: userId }];
    const scopedFilter = await this.buildScopeWhere(scope);
    if (Object.keys(scopedFilter).length > 0) {
      filters.push(scopedFilter);
    }

    const user = await this.prisma.users.findFirst({
      where: { AND: filters },
      select: { user_id: true },
    });

    if (!user) {
      throw new AppNotFoundException(ErrorCode.ADMIN_USER_NOT_FOUND);
    }
  }

  /**
   * GET /admin/users/:userId/history. Same territorial cut as the detail read
   * (404 ADMIN_USER_NOT_FOUND outside the actor scope); the role gate (admin,
   * assistant-admin, super-admin) lives on the route.
   */
  async getUserHistory(
    actorId: string,
    userId: string,
    opts: { limit?: number; cursor?: string },
  ): Promise<ListByUserResult> {
    if (opts.cursor !== undefined && !/^\d+$/.test(opts.cursor)) {
      throw new AppBadRequestException(ErrorCode.VALIDATION_FAILED);
    }
    await this.assertUserInActorScope(actorId, userId);
    return this.auditLogs.listByUser(userId, {
      limit: opts.limit,
      cursor: opts.cursor !== undefined ? BigInt(opts.cursor) : undefined,
    });
  }

  /**
   * Gate for actions on another user's account (resend invitation, set
   * password, reset MFA): the target is in the actor's territory
   * (assertUserInActorScope: 404 otherwise) AND the actor could create every
   * active global role the target holds (accountManageableRoles, built on
   * user-role-tiers: 403 GUARD_PERMISSION_DENIED otherwise). So an admin cannot take over another
   * admin or a super-admin, a local-field director cannot touch a union
   * director, and nobody acts on their own account through this path (no tier
   * may create its own role). Returns the target's email and active flag.
   */
  async assertCanManageUserAccount(
    actorId: string,
    userId: string,
  ): Promise<{ email: string | null; active: boolean | null }> {
    await this.assertUserInActorScope(actorId, userId);
    return this.assertActorOutranksTarget(actorId, userId);
  }

  /**
   * Tier half of assertCanManageUserAccount, for callers that already ran the
   * territorial check: 403 GUARD_PERMISSION_DENIED unless the actor could
   * create every active global role the target holds (so an equal or higher
   * tier, and the actor's own account, are refused).
   */
  private async assertActorOutranksTarget(
    actorId: string,
    userId: string,
  ): Promise<{ email: string | null; active: boolean | null }> {
    const globalRolesSelect = {
      email: true,
      active: true,
      users_roles: {
        where: {
          active: true,
          roles: { active: true, role_category: role_category.GLOBAL },
        },
        select: { roles: { select: { role_name: true } } },
      },
    } as const;
    const [actorRecord, targetRecord] = await Promise.all([
      this.prisma.users.findUnique({
        where: { user_id: actorId },
        select: globalRolesSelect,
      }),
      this.prisma.users.findUnique({
        where: { user_id: userId },
        select: globalRolesSelect,
      }),
    ]);
    if (!targetRecord) {
      throw new AppNotFoundException(ErrorCode.ADMIN_USER_NOT_FOUND);
    }
    const actorRoles = this.extractRoleNames(actorRecord?.users_roles ?? []);
    const targetRoles = this.extractRoleNames(targetRecord.users_roles);
    const manageable = accountManageableRoles(actorRoles);
    if (!targetRoles.every((role) => manageable.has(role))) {
      throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
    }

    return { email: targetRecord.email, active: targetRecord.active };
  }

  /**
   * Where POST /admin/users (and the bulk import, which calls it) places the
   * new user. The country, union and local field must agree with each other
   * (400) and the placement must fall inside the actor's own territory, the
   * same one resolveScope uses for the user list (403
   * ADMIN_USER_TERRITORY_OUT_OF_SCOPE): a division role places users in a
   * union of its division, a union role in its union, a local-field role in
   * its field. Only super-admin (scope ALL) places users anywhere, or nowhere.
   */
  private async assertCreateTerritory(
    actorId: string,
    dto: CreateAdminUserDto,
  ): Promise<void> {
    const localFieldId = dto.local_field_id ?? null;
    const localField =
      localFieldId === null
        ? null
        : await this.prisma.local_fields.findUnique({
            where: { local_field_id: localFieldId },
            select: { union_id: true },
          });
    if (localFieldId !== null && !localField) {
      throw new AppBadRequestException(ErrorCode.USER_LOCAL_FIELD_INVALID);
    }
    if (
      localField &&
      dto.union_id != null &&
      localField.union_id !== dto.union_id
    ) {
      throw new AppBadRequestException(
        ErrorCode.USER_LOCAL_FIELD_UNION_MISMATCH,
      );
    }

    const unionId = dto.union_id ?? localField?.union_id ?? null;
    const union =
      unionId === null
        ? null
        : await this.prisma.unions.findUnique({
            where: { union_id: unionId },
            select: { country_id: true, division_id: true },
          });
    if (unionId !== null && !union) {
      throw new AppBadRequestException(ErrorCode.USER_UNION_INVALID);
    }
    if (
      union &&
      dto.country_id != null &&
      union.country_id !== dto.country_id
    ) {
      throw new AppBadRequestException(ErrorCode.USER_UNION_COUNTRY_MISMATCH);
    }

    const scope = await this.resolveScope(actorId);
    const inScope =
      scope.type === 'ALL' ||
      (scope.type === 'DIVISION' &&
        union !== null &&
        union.division_id === scope.divisionId) ||
      (scope.type === 'UNION' && unionId === scope.unionId) ||
      (scope.type === 'LOCAL_FIELD' && localFieldId === scope.localFieldId);
    if (!inScope) {
      throw new AppForbiddenException(
        ErrorCode.ADMIN_USER_TERRITORY_OUT_OF_SCOPE,
      );
    }
  }

  /** Mirrors AuthService.JWT_TTL_SECONDS: the blacklist must outlive any access JWT. */
  private static readonly ACCESS_JWT_TTL_SECONDS = 28800;

  /**
   * Cuts a deactivated account off NOW: deletes every BA session (no refresh,
   * no db-session degraded pass), blacklists every access JWT issued up to this
   * second (the next request is a 401 with no extra query) and drops the cached
   * authorization context. Runs AFTER users.active=false committed. Session
   * deletion errors propagate (the admin must retry); a cache outage is logged
   * because the deleted sessions already fail the db-session check.
   */
  private async revokeAccessOfDeactivatedUser(userId: string): Promise<void> {
    await this.prisma.session.deleteMany({ where: { userId } });
    try {
      await this.tokenBlacklist.blacklistAllUserTokens(
        userId,
        AdminUsersService.ACCESS_JWT_TTL_SECONDS,
        { includeCurrentSecond: true },
      );
    } catch (error) {
      this.logger.error(
        `Could not blacklist access JWTs of deactivated user ${userId}; they stay valid until the session check rejects them or up to ${AdminUsersService.ACCESS_JWT_TTL_SECONDS}s: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    await this.authorizationContext.invalidateUserAuthorizationCache(userId);
  }

  /**
   * Gate for PATCH /admin/users/:userId*: the target is in the actor's
   * territory (404 ADMIN_USER_NOT_FOUND otherwise), the actor does not
   * deactivate/reject their own account (403
   * ADMIN_USER_CANNOT_DEACTIVATE_SELF, also for super-admin) and strictly
   * outranks the target's global roles (403 GUARD_PERMISSION_DENIED).
   */
  private async assertCanMutateUser(
    actorId: string,
    userId: string,
    deactivating: boolean,
  ): Promise<void> {
    await this.assertUserInActorScope(actorId, userId);
    if (deactivating && actorId === userId) {
      throw new AppForbiddenException(
        ErrorCode.ADMIN_USER_CANNOT_DEACTIVATE_SELF,
      );
    }
    await this.assertActorOutranksTarget(actorId, userId);
  }

  async updateUserApproval(
    actorId: string,
    userId: string,
    dto: UpdateUserApprovalDto,
  ) {
    await this.assertCanMutateUser(actorId, userId, !dto.approved);
    const updated = await this.prisma.users.update({
      where: { user_id: userId },
      data: {
        approval_status: dto.approved
          ? user_approval_status.approved
          : user_approval_status.rejected,
        rejection_reason: dto.approved ? null : (dto.rejection_reason ?? null),
        active: dto.approved,
      },
    });
    if (!dto.approved) await this.revokeAccessOfDeactivatedUser(userId);
    await this.auditLogs.recordEvent({
      entity_type: 'user',
      entity_id: userId,
      action: dto.approved ? 'USER_APPROVED' : 'USER_REJECTED',
      actor_user_id: actorId,
      target_user_id: userId,
    });
    return updated;
  }

  async updateUser(actorId: string, userId: string, dto: UpdateAdminUserDto) {
    await this.assertCanMutateUser(
      actorId,
      userId,
      dto.active === false ||
        dto.approval_status === user_approval_status.rejected,
    );

    // Build an explicit update payload so that only known Prisma columns are
    // forwarded. This guards against clients that send legacy field names such
    // as `approval` (numeric) or `approved` (bool) that no longer exist on the
    // users table.
    const data: Parameters<typeof this.prisma.users.update>[0]['data'] = {};

    if (typeof dto.active === 'boolean') data.active = dto.active;
    if (typeof dto.access_app === 'boolean') data.access_app = dto.access_app;
    if (typeof dto.access_panel === 'boolean')
      data.access_panel = dto.access_panel;
    if (dto.approval_status !== undefined)
      data.approval_status = dto.approval_status;
    if (typeof dto.rejection_reason === 'string')
      data.rejection_reason = dto.rejection_reason;

    const updated = await this.prisma.users.update({
      where: { user_id: userId },
      data,
    });
    if (data.active === false) await this.revokeAccessOfDeactivatedUser(userId);

    // Field names only (never values): the history shows what changed.
    const fields = Object.keys(data).filter((f) => f !== 'rejection_reason');
    await this.auditLogs.recordEvent({
      entity_type: 'user',
      entity_id: userId,
      action: 'USER_UPDATED',
      actor_user_id: actorId,
      target_user_id: userId,
      changes: {
        fields,
        ...(typeof data.active === 'boolean' ? { active: data.active } : {}),
        ...(data.approval_status !== undefined
          ? { approval_status: data.approval_status }
          : {}),
      },
    });
    return updated;
  }

  private static readonly DIVISION_SCOPE_ROLES: ReadonlyArray<string> = [
    GlobalRole.DIRECTOR_DIA,
    GlobalRole.ASSISTANT_DIA,
  ];
  private static readonly UNION_SCOPE_ROLES: ReadonlyArray<string> = [
    GlobalRole.DIRECTOR_UNION,
    GlobalRole.ASSISTANT_UNION,
  ];
  private static readonly LOCAL_FIELD_SCOPE_ROLES: ReadonlyArray<string> = [
    GlobalRole.DIRECTOR_LF,
    GlobalRole.ASSISTANT_LF,
  ];
  private static readonly ADMIN_SCOPE_ROLES: ReadonlyArray<string> = [
    GlobalRole.ADMIN,
    GlobalRole.ASSISTANT_ADMIN,
  ];
  private static readonly COORDINATOR_SCOPE_ROLES: ReadonlyArray<string> = [
    GlobalRole.COORDINATOR,
    GlobalRole.ZONE_COORDINATOR,
    GlobalRole.GENERAL_COORDINATOR,
  ];
  private static readonly PASTOR_SCOPE_ROLES: ReadonlyArray<string> = [
    GlobalRole.PASTOR,
  ];

  /**
   * Resolves whether the actor is allowed to create a user with the given target role.
   * Returns true if allowed, false if forbidden.
   *
   * Hierarchy (highest to lowest):
   *   super-admin > admin > director-dia/assistant-dia > director-union/assistant-union > director-lf/assistant-lf
   */
  private actorCanCreateRole(
    actorRoles: string[],
    targetRole: string,
  ): boolean {
    return resolveAllowedTargetRoles(actorRoles).includes(targetRole);
  }

  /**
   * Public helper: resolve the list of target roles the given actor may
   * assign at creation time. Returns [] if the actor is not in any
   * recognized admin tier.
   */
  async getAllowedTargetRolesForActor(actorId: string): Promise<string[]> {
    const actorRecord = await this.prisma.users.findUnique({
      where: { user_id: actorId },
      select: {
        users_roles: {
          where: {
            active: true,
            roles: { active: true, role_category: role_category.GLOBAL },
          },
          select: { roles: { select: { role_name: true } } },
        },
      },
    });
    const actorRoles = this.extractRoleNames(actorRecord?.users_roles ?? []);
    return resolveAllowedTargetRoles(actorRoles);
  }

  /**
   * Admin-initiated single user creation with invite email.
   *
   * Steps:
   *  1. Pre-flight email uniqueness check (before hitting BetterAuthService)
   *  2. Validate target role exists in DB as GLOBAL + active
   *  3. Scope check — actor cannot create a user with a higher role than allowed
   *  4. Generate cryptographically random temp password (memory only, never logged)
   *  5. Create user via BetterAuthService.createUser — discard session/accessToken
   *  6. Update users profile fields (country, union, local_field, access flags)
   *  7. Assign global role via users_roles and create users_pr (one transaction)
   *  8. Send the 7-day invitation so the new user can set their own password
   *  9. Return { user_id, email, invite_email_sent }
   */
  async createAdminUser(
    actorId: string,
    dto: CreateAdminUserDto,
  ): Promise<CreateAdminUserResponseDto> {
    // 1. Pre-flight email uniqueness check
    const email = normalizeEmail(dto.email);
    const existing = await this.prisma.users.findUnique({
      where: { email },
      select: { user_id: true },
    });
    if (existing) {
      throw new AppConflictException(ErrorCode.AUTH_EMAIL_ALREADY_IN_USE);
    }

    // 2. Validate target role exists in DB
    const matchedRole = await this.prisma.roles.findFirst({
      where: {
        role_name: dto.role,
        role_category: role_category.GLOBAL,
        active: true,
      },
      select: { role_id: true, role_name: true },
    });
    if (!matchedRole) {
      throw new AppBadRequestException(ErrorCode.RBAC_ROLE_NOT_FOUND, {
        role: dto.role,
      });
    }

    // 3. Scope check — resolve actor's global roles and enforce hierarchy
    const actorRecord = await this.prisma.users.findUnique({
      where: { user_id: actorId },
      select: {
        users_roles: {
          where: {
            active: true,
            roles: { active: true, role_category: role_category.GLOBAL },
          },
          select: { roles: { select: { role_name: true } } },
        },
      },
    });
    const actorRoles = this.extractRoleNames(actorRecord?.users_roles ?? []);

    if (!this.actorCanCreateRole(actorRoles, dto.role)) {
      throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
    }

    // 3b. Roles that cannot exist without a Field. Checked BEFORE Better Auth
    // creates anything, so a rejection leaves no user, role, users_pr or email.
    if (
      this.roleRequiresLocalField(dto.role) &&
      (dto.local_field_id === undefined || dto.local_field_id === null)
    ) {
      throw new AppBadRequestException(
        ErrorCode.ADMIN_USER_LOCAL_FIELD_REQUIRED,
      );
    }

    // 3c. The new user lands inside the actor's territory, also checked
    // before anything is created.
    await this.assertCreateTerritory(actorId, dto);

    // 4. Generate temp password — never logged, exists in memory only
    // 18 random bytes → 24 base64url chars + fixed suffix satisfies most policies
    const tempPassword = `${randomBytes(18).toString('base64url')}Aa1!`;

    const fullName = [dto.name, dto.paternal_last_name, dto.maternal_last_name]
      .filter(Boolean)
      .join(' ');

    // 5. Create user via BetterAuthService — discard session and accessToken
    const { user: baUser } = await this.betterAuthService.createUser(
      email,
      tempPassword,
      fullName,
    );
    const newUserId = baUser.id;

    // 6. Update profile fields. Only fields that exist on the `users` model are set.
    // NOTE: `users` model has no `phone` or `created_by` columns — omitted intentionally.
    const profileData: Prisma.usersUpdateInput = {
      name: dto.name,
      paternal_last_name: dto.paternal_last_name,
      maternal_last_name: dto.maternal_last_name ?? null,
      active: true,
      access_app: true,
      access_panel: true,
    };
    if (dto.country_id !== undefined) {
      profileData.countries = { connect: { country_id: dto.country_id } };
    }
    if (dto.union_id !== undefined) {
      profileData.unions = { connect: { union_id: dto.union_id } };
    }
    if (dto.local_field_id !== undefined) {
      profileData.local_fields = {
        connect: { local_field_id: dto.local_field_id },
      };
    }

    // 7. Profile update, role assignment and the post-registration row run
    // atomically. `skipDuplicates` keeps the insert idempotent. If any of them
    // fails the whole transaction rolls back and the user Better Auth just
    // created is removed too, so nothing half-created is left behind.
    try {
      await this.prisma.$transaction([
        this.prisma.users.update({
          where: { user_id: newUserId },
          data: profileData,
        }),
        this.prisma.users_roles.create({
          data: {
            user_id: newUserId,
            role_id: matchedRole.role_id,
            active: true,
          },
        }),
        this.prisma.users_pr.createMany({
          data: [{ user_id: newUserId }],
          skipDuplicates: true,
        }),
      ]);
    } catch (err) {
      await this.discardPartiallyCreatedUser(newUserId);
      throw err;
    }

    // 8. Send the 7-day invitation so the user can set their own password
    // If email is disabled, catch gracefully — user is already created
    let invite_email_sent = true;
    try {
      await this.betterAuthService.sendInvitation(newUserId);
    } catch (err) {
      if (err instanceof ServiceUnavailableException) {
        invite_email_sent = false;
        this.logger.warn(
          `Admin user created but invite email not sent (EMAIL_ENABLED=false): user_id=${newUserId}`,
        );
      } else {
        // Re-throw unexpected errors
        throw err;
      }
    }

    // 9. Audit log — no PII, no password
    this.logger.log(
      `Admin user created: user_id=${newUserId} role=${dto.role} actor=${actorId}`,
    );

    return { user_id: newUserId, email, invite_email_sent };
  }

  /** True for roles that need a Field (see `ROLES_REQUIRING_LOCAL_FIELD`). */
  private roleRequiresLocalField(role: string): boolean {
    return (ROLES_REQUIRING_LOCAL_FIELD as readonly string[]).includes(role);
  }

  /**
   * Best-effort removal of a user whose creation transaction failed after
   * Better Auth had already inserted the row. Cascades to account, session and
   * users_pr. A failure here is logged, never thrown over the original error.
   */
  private async discardPartiallyCreatedUser(userId: string): Promise<void> {
    try {
      await this.prisma.users.delete({ where: { user_id: userId } });
    } catch (cleanupError) {
      this.logger.error(
        `Could not remove partially created user ${userId}: ${
          cleanupError instanceof Error
            ? cleanupError.message
            : String(cleanupError)
        }`,
      );
    }
  }

  private async resolveActiveEcclesiasticalYearId(): Promise<number | null> {
    const today = businessToday();
    const currentYear = await this.prisma.ecclesiastical_years.findFirst({
      where: {
        start_date: { lte: today },
        end_date: { gte: today },
      },
      select: {
        year_id: true,
      },
    });

    return currentYear?.year_id ?? null;
  }

  private getActorGlobalPermissions(
    resolvedAuthorization: ResolvedAuthorizationProfile,
  ): Set<string> {
    return new Set(
      resolvedAuthorization.authorization.grants.global_roles.flatMap(
        (grant) => grant.permissions,
      ),
    );
  }

  private buildSensitiveBlocks(
    user: AdminUserDetailRecord,
    actorGlobalPermissions: Set<string>,
  ): {
    health: SensitiveHealthBlock | null;
    emergency_contacts: AdminUserDetailRecord['emergency_contact'] | null;
    post_registration: MinimalPostRegistrationBlock | null;
  } {
    return {
      health: this.canReadSensitiveFamily(actorGlobalPermissions, 'health')
        ? this.buildHealthBlock(user)
        : null,
      emergency_contacts: this.canReadSensitiveFamily(
        actorGlobalPermissions,
        'emergency_contacts',
      )
        ? user.emergency_contact
        : null,
      post_registration: this.canReadSensitiveFamily(
        actorGlobalPermissions,
        'post_registration',
      )
        ? this.buildMinimalPostRegistrationBlock(user)
        : null,
    };
  }

  /**
   * Who answers for this user and for whom this user answers (family profiles).
   * Three reads, all by the user id: the rows as dependent (history included,
   * revoked rows show who left and why), the live rows as guardian and the
   * dependent profile. Contact data is limited to the guardian's e-mail.
   */
  private async buildGuardianshipsBlock(
    userId: string,
  ): Promise<AdminGuardianshipsBlock> {
    const [asDependent, asGuardian, profile] = await Promise.all([
      this.prisma.guardianships.findMany({
        where: { dependent_user_id: userId },
        orderBy: { created_at: 'asc' },
        select: {
          guardianship_id: true,
          guardian_user_id: true,
          is_primary: true,
          is_custodian: true,
          consent_status: true,
          verification_method: true,
          verified_at: true,
          external_name: true,
          is_test_data: true,
          created_at: true,
          revoked_at: true,
          revoked_reason: true,
          relationship_type: { select: { name: true } },
          guardian: {
            select: {
              user_id: true,
              name: true,
              paternal_last_name: true,
              email: true,
              active: true,
            },
          },
          custodian_club: { select: { club_id: true, name: true } },
          verifier: {
            select: {
              user_id: true,
              name: true,
              paternal_last_name: true,
            },
          },
          consent_evidences: {
            where: { superseded_at: null, purged_at: null },
            select: { evidence_id: true },
            take: 1,
          },
        },
      }),
      this.prisma.guardianships.findMany({
        where: {
          guardian_user_id: userId,
          is_custodian: false,
          consent_status: { not: 'revoked' },
        },
        orderBy: { created_at: 'asc' },
        select: {
          guardianship_id: true,
          is_primary: true,
          consent_status: true,
          relationship_type: { select: { name: true } },
          dependent: {
            select: {
              user_id: true,
              name: true,
              paternal_last_name: true,
              birthday: true,
            },
          },
        },
      }),
      this.prisma.dependent_profiles.findUnique({
        where: { user_id: userId },
        select: {
          created_at: true,
          created_by_user_id: true,
          frozen_at: true,
          purge_after: true,
          majority_notice_sent_at: true,
          released_at: true,
          release_deadline_at: true,
          release_accepted_at: true,
          release_completed_at: true,
          release_source: true,
          frozen_reason: true,
        },
      }),
    ]);

    const fullName = (
      person: { name: string | null; paternal_last_name: string | null } | null,
    ) =>
      [person?.name, person?.paternal_last_name]
        .filter((part): part is string => !!part && part.trim().length > 0)
        .join(' ');

    return {
      as_dependent: asDependent.map((row) => ({
        guardianship_id: row.guardianship_id,
        guardian: row.guardian
          ? {
              user_id: row.guardian.user_id,
              display_name: fullName(row.guardian),
              // A deleted account keeps an anonymized placeholder address.
              email: isDeletedAccountSnapshot(row.guardian)
                ? null
                : row.guardian.email,
            }
          : null,
        custodian_club: row.custodian_club
          ? {
              club_id: row.custodian_club.club_id,
              name: row.custodian_club.name,
            }
          : null,
        external_name: row.external_name,
        relationship_type_name: row.relationship_type?.name ?? null,
        is_primary: row.is_primary,
        is_custodian: row.is_custodian,
        consent_status: row.consent_status,
        verification_method: row.verification_method,
        verified_at: row.verified_at,
        verified_by: row.verifier
          ? {
              user_id: row.verifier.user_id,
              display_name: fullName(row.verifier),
            }
          : null,
        evidence_uploaded: row.consent_evidences.length > 0,
        is_test_data: row.is_test_data,
        created_at: row.created_at,
        revoked_at: row.revoked_at,
        revoked_reason: row.revoked_reason,
      })),
      as_guardian: asGuardian.map((row) => ({
        guardianship_id: row.guardianship_id,
        dependent: {
          user_id: row.dependent.user_id,
          display_name: fullName(row.dependent),
          birthday: row.dependent.birthday,
        },
        relationship_type_name: row.relationship_type?.name ?? null,
        is_primary: row.is_primary,
        consent_status: row.consent_status,
      })),
      dependent_profile: profile,
    };
  }

  /**
   * Own login + paired phones of the user (family profiles 3c). Two reads, plus
   * one existence check for the consent state only when a login exists.
   */
  private async buildFamilyAccessBlock(
    userId: string,
  ): Promise<AdminFamilyAccessBlock> {
    const historySince = new Date(Date.now() - REVOKED_DEVICE_HISTORY_MS);
    const [login, devices] = await Promise.all([
      this.prisma.supervised_logins.findUnique({
        where: { user_id: userId },
        select: {
          method: true,
          login_handle: true,
          origin: true,
          enabled_at: true,
          password_set_by: true,
          pending_since: true,
          disabled_at: true,
          disabled_reason: true,
          enabled_by: {
            select: { user_id: true, name: true, paternal_last_name: true },
          },
        },
      }),
      this.prisma.linked_devices.findMany({
        where: {
          dependent_user_id: userId,
          OR: [{ revoked_at: null }, { revoked_at: { gte: historySince } }],
        },
        orderBy: { paired_at: 'desc' },
        select: {
          linked_device_id: true,
          label: true,
          platform: true,
          app_version: true,
          paired_at: true,
          last_seen_at: true,
          absolute_expires_at: true,
          revoked_at: true,
          revoked_reason: true,
          paired_by: {
            select: { user_id: true, name: true, paternal_last_name: true },
          },
        },
      }),
    ]);

    const fullName = (
      person: { name: string | null; paternal_last_name: string | null } | null,
    ) =>
      [person?.name, person?.paternal_last_name]
        .filter((part): part is string => !!part && part.trim().length > 0)
        .join(' ');

    let supervision: AdminFamilyAccessBlock['supervision'] = null;
    if (login) {
      // The same consent the request-time resolver counts: verified, real
      // (not seeded test data), not revoked. Club custody counts.
      const consent = await this.prisma.guardianships.findFirst({
        where: {
          dependent_user_id: userId,
          consent_status: 'verified',
          is_test_data: false,
          revoked_at: null,
        },
        select: { guardianship_id: true },
      });
      supervision = consent ? 'active' : 'pending_guardian';
    }

    return {
      supervision,
      supervised_login:
        login && supervision
          ? {
              status: login.disabled_at ? 'disabled' : supervision,
              method: login.method as 'email' | 'handle',
              login_handle: login.login_handle,
              origin: login.origin as 'self_registered' | 'guardian_enabled',
              enabled_at: login.enabled_at,
              enabled_by: login.enabled_by
                ? {
                    user_id: login.enabled_by.user_id,
                    display_name: fullName(login.enabled_by),
                  }
                : null,
              disabled_at: login.disabled_at,
              disabled_reason: login.disabled_reason,
              password_set_by: login.password_set_by as 'guardian' | 'self',
              pending_since: login.pending_since,
            }
          : null,
      linked_devices: devices.map((device) => ({
        linked_device_id: device.linked_device_id,
        label: device.label,
        platform: device.platform,
        app_version: device.app_version,
        status: device.revoked_at ? ('revoked' as const) : ('active' as const),
        paired_by: {
          user_id: device.paired_by.user_id,
          display_name: fullName(device.paired_by),
        },
        paired_at: device.paired_at,
        last_seen_at: device.last_seen_at,
        absolute_expires_at: device.absolute_expires_at,
        revoked_at: device.revoked_at,
        revoked_reason: device.revoked_reason,
      })),
    };
  }

  private canReadSensitiveFamily(
    actorGlobalPermissions: Set<string>,
    family: SensitiveUserSubresourceFamily,
  ): boolean {
    const policy = getSensitiveUserSubresourcePolicy(family, 'read');

    return (
      actorGlobalPermissions.has(policy.finePermission) ||
      actorGlobalPermissions.has(policy.legacyFallbackPermission)
    );
  }

  private buildHealthBlock(user: AdminUserDetailRecord): SensitiveHealthBlock {
    return {
      blood: user.blood,
      allergies: (user.users_allergies ?? [])
        .filter(
          (item): item is typeof item & { allergy_id: number } =>
            item.allergy_id !== null,
        )
        .map((item) => ({
          allergy_id: item.allergy_id,
          name: item.other_text ?? item.allergies?.name ?? null,
        })),
      diseases: (user.users_diseases ?? []).map((item) => ({
        disease_id: item.disease_id,
        name: item.diseases?.name ?? null,
      })),
      medicines: (user.users_medicines ?? []).map((item) => ({
        medicine_id: item.medicine_id,
        name: item.other_text ?? item.medicines?.name ?? null,
      })),
    };
  }

  private buildMinimalPostRegistrationBlock(
    user: AdminUserDetailRecord,
  ): MinimalPostRegistrationBlock | null {
    const latestPostRegistration = user.users_pr ?? null;

    if (!latestPostRegistration) {
      return null;
    }

    return {
      complete: latestPostRegistration.complete,
      profile_picture_complete: latestPostRegistration.profile_picture_complete,
      personal_info_complete: latestPostRegistration.personal_info_complete,
      club_selection_complete: latestPostRegistration.club_selection_complete,
      date_completed: latestPostRegistration.date_completed ?? null,
    };
  }

  private async resolveScope(
    actorUserId: string,
    resolvedAuthorization?: ResolvedAuthorizationProfile,
  ): Promise<ActorScope> {
    const resolved =
      resolvedAuthorization ??
      (await this.authorizationContext.resolveUserAuthorization(actorUserId));
    const roles = this.extractResolvedRoleNames(resolved);

    if (roles.includes(GlobalRole.SUPER_ADMIN)) {
      return { type: 'ALL', roles };
    }

    const globalScope = resolved.authorization.effective.scope.global;

    if (this.hasAnyRole(roles, AdminUsersService.DIVISION_SCOPE_ROLES)) {
      const divisionId = globalScope.division?.id;

      if (typeof divisionId === 'number') {
        return { type: 'DIVISION', roles, divisionId };
      }

      throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
    }

    if (this.hasAnyRole(roles, AdminUsersService.UNION_SCOPE_ROLES)) {
      const unionId = globalScope.union?.id;

      if (typeof unionId === 'number') {
        return { type: 'UNION', roles, unionId };
      }

      throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
    }

    if (this.hasAnyRole(roles, AdminUsersService.LOCAL_FIELD_SCOPE_ROLES)) {
      const localFieldId = globalScope.local_field?.id;

      if (typeof localFieldId === 'number') {
        return { type: 'LOCAL_FIELD', roles, localFieldId };
      }

      throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
    }

    if (this.hasAnyRole(roles, AdminUsersService.ADMIN_SCOPE_ROLES)) {
      if (typeof globalScope.union?.id === 'number') {
        return { type: 'UNION', roles, unionId: globalScope.union.id };
      }

      if (typeof globalScope.local_field?.id === 'number') {
        return {
          type: 'LOCAL_FIELD',
          roles,
          localFieldId: globalScope.local_field.id,
        };
      }

      if (typeof globalScope.division?.id === 'number') {
        return {
          type: 'DIVISION',
          roles,
          divisionId: globalScope.division.id,
        };
      }

      throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
    }

    if (this.hasAnyRole(roles, AdminUsersService.COORDINATOR_SCOPE_ROLES)) {
      const clubSectionIds =
        await this.coordinationService.getEffectiveCoordinatorSectionIds(
          actorUserId,
        );

      if (clubSectionIds.length > 0) {
        return { type: 'SECTIONS', roles, clubSectionIds };
      }

      throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
    }

    if (this.hasAnyRole(roles, AdminUsersService.PASTOR_SCOPE_ROLES)) {
      // A pastor's scope is the clubs of the districts they serve, not their
      // home local field (same rule as club detail and investiture requests).
      const clubSectionIds = await this.pastorDistrictSectionIds(actorUserId);

      if (clubSectionIds.length > 0) {
        return { type: 'SECTIONS', roles, clubSectionIds };
      }

      throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
    }

    if (roles.length === 0) {
      throw new AppForbiddenException(
        ErrorCode.ADMIN_USER_NO_GLOBAL_PERMISSIONS,
      );
    }

    throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
  }

  private async pastorDistrictSectionIds(userId: string): Promise<number[]> {
    const districtIds = await activePastorDistrictIds(this.prisma, userId);
    if (districtIds.length === 0) {
      return [];
    }
    const sections = await this.prisma.club_sections.findMany({
      where: { clubs: { districlub_type_id: { in: districtIds } } },
      select: { club_section_id: true },
    });
    return sections.map((section) => section.club_section_id);
  }

  private buildListOrderBy(
    query: AdminListUsersQueryDto,
  ): Prisma.usersOrderByWithRelationInput[] {
    const sortDir = query.sortOrder ?? 'asc';

    if (query.sortBy === 'created_at') {
      return [{ created_at: sortDir }, { user_id: 'asc' }];
    }

    return [
      { name: { sort: sortDir, nulls: 'last' } },
      { paternal_last_name: { sort: sortDir, nulls: 'last' } },
      { maternal_last_name: { sort: sortDir, nulls: 'last' } },
      { user_id: 'asc' },
    ];
  }

  private async buildListWhere(
    scope: ActorScope,
    query: AdminListUsersQueryDto,
    now: Date = new Date(),
  ): Promise<Prisma.usersWhereInput> {
    const filters: Prisma.usersWhereInput[] = [];
    const scopedFilter = await this.buildScopeWhere(scope);

    if (Object.keys(scopedFilter).length > 0) {
      filters.push(scopedFilter);
    }

    if (typeof query.active === 'boolean') {
      filters.push({ active: query.active });
    }

    // Every word must match some name column or the email, ignoring accents.
    // Prisma cannot fold accents, so the matching users are found in SQL first.
    const tokens = searchTokens(query.search);
    if (tokens.length > 0) {
      const matches = await this.prisma.$queryRaw<{ user_id: string }[]>(
        Prisma.sql`SELECT u.user_id FROM users u WHERE ${accentInsensitiveMatchSql(
          ['u.name', 'u.paternal_last_name', 'u.maternal_last_name', 'u.email'],
          tokens,
        )}`,
      );
      filters.push({ user_id: { in: matches.map((match) => match.user_id) } });
    }

    const role = query.role?.trim();
    if (role) {
      filters.push({
        OR: [
          {
            users_roles: {
              some: {
                active: true,
                roles: {
                  active: true,
                  role_category: role_category.GLOBAL,
                  role_name: {
                    equals: role,
                    mode: 'insensitive',
                  },
                },
              },
            },
          },
          {
            club_role_assignments: {
              some: {
                ...roleHolderAssignmentWhere(now),
                roles: {
                  active: true,
                  role_category: role_category.CLUB,
                  role_name: {
                    equals: role,
                    mode: 'insensitive',
                  },
                },
              },
            },
          },
        ],
      });
    }

    if (scope.type !== 'SECTIONS') {
      if (query.unionId) {
        filters.push(
          memberInUnionWhere(
            query.unionId,
            await this.memberScope.effectiveAssignmentForScope({
              level: 'union',
              unionId: query.unionId,
            }),
          ),
        );
      }

      if (query.localFieldId) {
        filters.push(
          memberInLocalFieldWhere(
            query.localFieldId,
            await this.memberScope.effectiveAssignmentForLocalField(
              query.localFieldId,
            ),
          ),
        );
      }
    }

    if (filters.length === 0) {
      return {};
    }

    if (filters.length === 1) {
      return filters[0];
    }

    return { AND: filters };
  }

  private async buildScopeWhere(
    scope: ActorScope,
  ): Promise<Prisma.usersWhereInput> {
    if (scope.type === 'ALL') {
      return {};
    }

    if (scope.type === 'DIVISION') {
      return memberInDivisionWhere(
        scope.divisionId!,
        await this.memberScope.effectiveAssignmentForScope({
          level: 'division',
          divisionId: scope.divisionId!,
        }),
      );
    }

    if (scope.type === 'UNION') {
      return memberInUnionWhere(
        scope.unionId!,
        await this.memberScope.effectiveAssignmentForScope({
          level: 'union',
          unionId: scope.unionId!,
        }),
      );
    }

    if (scope.type === 'SECTIONS') {
      return {
        club_role_assignments: {
          some: {
            club_section_id: { in: scope.clubSectionIds ?? [] },
            active: true,
          },
        },
      };
    }

    return memberInLocalFieldWhere(
      scope.localFieldId!,
      await this.memberScope.effectiveAssignmentForLocalField(
        scope.localFieldId!,
      ),
    );
  }

  private toScopeMeta(scope: ActorScope): ScopeMeta {
    return {
      type: scope.type,
      roles: scope.roles,
      division_id: scope.divisionId ?? null,
      union_id: scope.unionId ?? null,
      local_field_id: scope.localFieldId ?? null,
      club_section_ids: scope.clubSectionIds ?? null,
    };
  }

  private hasAnyRole(
    roles: string[],
    candidates: ReadonlyArray<string>,
  ): boolean {
    return candidates.some((role) => roles.includes(role));
  }

  private extractResolvedRoleNames(
    resolved: ResolvedAuthorizationProfile,
  ): string[] {
    return [
      ...new Set(
        resolved.authorization.grants.global_roles.map((grant) =>
          grant.role_name.toLowerCase(),
        ),
      ),
    ];
  }

  private extractRoleNames(
    assignments: Array<{ roles: { role_name: string } }>,
  ): string[] {
    return [...new Set(assignments.map((item) => item.roles.role_name))];
  }

  private async toListItem(
    user: AdminUserListRecord,
  ): Promise<AdminUserListItem> {
    const roles = [
      ...new Set([
        ...this.extractRoleNames(user.users_roles),
        ...this.extractRoleNames(user.club_role_assignments ?? []),
      ]),
    ].sort((a, b) => a.localeCompare(b));
    const isDeleted = isDeletedAccountSnapshot(user);
    const postRegistration = user.users_pr
      ? {
          complete: user.users_pr.complete,
          profile_picture_complete: user.users_pr.profile_picture_complete,
          personal_info_complete: user.users_pr.personal_info_complete,
          club_selection_complete: user.users_pr.club_selection_complete,
        }
      : null;

    return {
      user_id: user.user_id,
      email: user.email,
      name: user.name,
      paternal_last_name: user.paternal_last_name,
      maternal_last_name: user.maternal_last_name,
      full_name: [user.name, user.paternal_last_name, user.maternal_last_name]
        .filter(Boolean)
        .join(' ')
        .trim(),
      is_deleted: isDeleted,
      user_image: await this.resolvePrivateProfileUrl(user.user_image),
      active: user.active,
      access_app: user.access_app ?? false,
      access_panel: user.access_panel ?? false,
      country: user.countries
        ? {
            country_id: user.countries.country_id,
            name: user.countries.name,
          }
        : null,
      union: user.unions
        ? {
            union_id: user.unions.union_id,
            name: user.unions.name,
          }
        : null,
      local_field: user.local_fields
        ? {
            local_field_id: user.local_fields.local_field_id,
            union_id: user.local_fields.union_id,
            name: user.local_fields.name,
          }
        : null,
      roles,
      global_roles: this.extractRoleNames(user.users_roles).sort((a, b) =>
        a.localeCompare(b),
      ),
      current_class: user.enrollments?.[0]?.classes
        ? {
            name: user.enrollments[0].classes.name,
            asset_code: user.enrollments[0].classes.asset_code,
          }
        : null,
      club_assignments: this.toCompactClubAssignments(
        user.club_role_assignments ?? [],
      ),
      post_registration: postRegistration,
      created_at: user.created_at,
    };
  }

  private toCompactClubAssignments(
    assignments: AdminUserListRecord['club_role_assignments'],
  ): AdminUserListItem['club_assignments'] {
    const rank: Record<string, number> = {
      director: 0,
      [ClubRole.DEPUTY_DIRECTOR]: 1,
      secretary: 2,
      [ClubRole.SECRETARY_TREASURER]: 3,
      treasurer: 4,
      counselor: 5,
      instructor: 6,
      member: 9,
    };

    return [...assignments]
      .map((assignment) => ({
        assignment_id: assignment.assignment_id,
        role_name: assignment.roles.role_name,
        status: assignment.status ?? 'active',
        section_name: assignment.club_sections?.club_types?.name ?? null,
        club_name: assignment.club_sections?.clubs?.name ?? null,
      }))
      .sort((a, b) => {
        const byRole =
          (rank[a.role_name.toLowerCase()] ?? 8) -
          (rank[b.role_name.toLowerCase()] ?? 8);
        if (byRole !== 0) {
          return byRole;
        }
        return (a.section_name ?? '').localeCompare(
          b.section_name ?? '',
          'es',
          { sensitivity: 'base' },
        );
      });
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
          expiresInSeconds: AdminUsersService.PRIVATE_ASSET_URL_TTL_SECONDS,
        },
      );
    } catch (error) {
      this.logger.warn(
        'Failed to generate signed URL for admin user profile. Returning original value.',
        error,
      );
      return value;
    }
  }

  // ── Bulk user upload ────────────────────────────────────────────────────────

  /**
   * Parse and process a bulk user creation file (.xlsx or .csv).
   *
   * Contract:
   *  - HTTP 200 always (per-row results carry status).
   *  - Per-row errors do NOT abort the batch — processing continues.
   *  - Each row delegates to the existing createAdminUser() for full
   *    scope/hierarchy checks and invite email behaviour.
   */
  async bulkCreateAdminUsers(
    actorId: string,
    fileBuffer: Buffer,
    _mimeType: string,
  ): Promise<BulkUsersResult> {
    const EXPECTED_HEADERS = [
      'email',
      'name',
      'paternal_last_name',
      'maternal_last_name',
      'role',
      'country_id',
      'union_id',
      'local_field_id',
    ] as const;

    const VALID_ROLES = new Set<string>([
      GlobalRole.USER,
      GlobalRole.COORDINATOR,
      GlobalRole.ZONE_COORDINATOR,
      GlobalRole.GENERAL_COORDINATOR,
      GlobalRole.PASTOR,
      GlobalRole.ASSISTANT_LF,
      GlobalRole.DIRECTOR_LF,
      GlobalRole.ASSISTANT_UNION,
      GlobalRole.DIRECTOR_UNION,
      GlobalRole.ASSISTANT_DIA,
      GlobalRole.DIRECTOR_DIA,
      GlobalRole.ADMIN,
    ]);

    const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    // 1. Parse the workbook
    const XLSX = loadXlsx();
    const wb = XLSX.read(fileBuffer, {
      type: 'buffer',
      cellDates: false,
      raw: true,
    });

    const sheetName = wb.SheetNames[0];
    if (!sheetName) {
      throw new AppBadRequestException(ErrorCode.ADMIN_BULK_EMPTY_FILE);
    }

    const sheet = wb.Sheets[sheetName];
    // header:1 → array of arrays; defval:'' → missing cells become ''
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      defval: '',
      header: 1,
    });

    if (rows.length < 2) {
      throw new AppBadRequestException(ErrorCode.ADMIN_BULK_EMPTY_FILE);
    }

    // 2. Validate headers (case-insensitive)
    const headerRow = rows[0].map((h) =>
      String(h ?? '')
        .trim()
        .toLowerCase(),
    );
    const normalizedExpected = EXPECTED_HEADERS.map((h) => h.toLowerCase());
    const invalidHeaders = normalizedExpected.filter(
      (h) => !headerRow.includes(h),
    );
    if (invalidHeaders.length > 0) {
      throw new AppBadRequestException(ErrorCode.ADMIN_BULK_INVALID_HEADERS, {
        expected: EXPECTED_HEADERS.join(', '),
        missing: invalidHeaders.join(', '),
      });
    }

    // Build column-index map from actual header row
    const colIndex = (name: string): number =>
      headerRow.indexOf(name.toLowerCase());

    const dataRows = rows.slice(1);

    // 3. Cap at 500 rows
    if (dataRows.length > 500) {
      throw new AppBadRequestException(ErrorCode.ADMIN_BULK_TOO_MANY_ROWS, {
        max: 500,
        received: dataRows.length,
      });
    }

    // 4. Process rows
    const results: BulkUserRowResult[] = [];
    const seenEmails = new Set<string>();
    let succeeded = 0;
    let failed = 0;

    const getCell = (row: unknown[], colName: string): string => {
      const idx = colIndex(colName);
      if (idx < 0) return '';
      return String(row[idx] ?? '').trim();
    };

    const parseOptionalInt = (value: string): number | undefined => {
      if (!value) return undefined;
      const n = parseInt(value, 10);
      return isNaN(n) ? undefined : n;
    };

    for (let i = 0; i < dataRows.length; i++) {
      const rowNumber = i + 2; // 1-indexed, row 1 is headers
      const row = dataRows[i];

      const rawEmail = getCell(row, 'email').toLowerCase();
      const name = getCell(row, 'name');
      const paternalLastName = getCell(row, 'paternal_last_name');
      const maternalLastName = getCell(row, 'maternal_last_name') || undefined;
      const role = getCell(row, 'role');
      const countryIdRaw = getCell(row, 'country_id');
      const unionIdRaw = getCell(row, 'union_id');
      const localFieldIdRaw = getCell(row, 'local_field_id');

      const countryId = parseOptionalInt(countryIdRaw);
      const unionId = parseOptionalInt(unionIdRaw);
      const localFieldId = parseOptionalInt(localFieldIdRaw);

      // Validate required fields
      if (!rawEmail || !name || !paternalLastName || !role) {
        results.push({
          row: rowNumber,
          email: rawEmail || null,
          status: 'error',
          error_code: 'VALIDATION_FAILED',
          error_message:
            'Campos requeridos faltantes: email, name, paternal_last_name, role',
        });
        failed++;
        continue;
      }

      // Validate email format
      if (!EMAIL_REGEX.test(rawEmail)) {
        results.push({
          row: rowNumber,
          email: rawEmail,
          status: 'error',
          error_code: 'VALIDATION_FAILED',
          error_message: `Formato de email inválido: ${rawEmail}`,
        });
        failed++;
        continue;
      }

      // Validate role
      if (!VALID_ROLES.has(role)) {
        results.push({
          row: rowNumber,
          email: rawEmail,
          status: 'error',
          error_code: 'INVALID_ROLE',
          error_message: `Rol inválido: ${role}. Roles válidos: ${[...VALID_ROLES].join(', ')}`,
        });
        failed++;
        continue;
      }

      // Roles that need a Field: report the row, keep processing the rest.
      if (this.roleRequiresLocalField(role) && localFieldId === undefined) {
        results.push({
          row: rowNumber,
          email: rawEmail,
          status: 'error',
          error_code: 'LOCAL_FIELD_REQUIRED',
          error_message: `El rol ${role} requiere local_field_id`,
        });
        failed++;
        continue;
      }

      // Detect duplicate within this file
      if (seenEmails.has(rawEmail)) {
        results.push({
          row: rowNumber,
          email: rawEmail,
          status: 'error',
          error_code: 'DUPLICATE_IN_FILE',
          error_message: `Email duplicado en el archivo: ${rawEmail}`,
        });
        failed++;
        continue;
      }

      // Attempt creation
      try {
        const dto: CreateAdminUserDto = {
          email: rawEmail,
          name,
          paternal_last_name: paternalLastName,
          maternal_last_name: maternalLastName,
          role,
          country_id: countryId,
          union_id: unionId,
          local_field_id: localFieldId,
        };

        const created = await this.createAdminUser(actorId, dto);

        seenEmails.add(rawEmail);
        results.push({
          row: rowNumber,
          email: rawEmail,
          status: 'success',
          user_id: created.user_id,
          invite_email_sent: created.invite_email_sent,
        });
        succeeded++;
      } catch (err: unknown) {
        seenEmails.add(rawEmail); // prevent duplicate processing

        if (
          err instanceof AppConflictException &&
          err.code === ErrorCode.AUTH_EMAIL_ALREADY_IN_USE
        ) {
          results.push({
            row: rowNumber,
            email: rawEmail,
            status: 'error',
            error_code: 'EMAIL_ALREADY_IN_USE',
            error_message: 'El email ya está registrado en el sistema',
          });
        } else if (
          err instanceof AppBadRequestException &&
          err.code === ErrorCode.ADMIN_USER_LOCAL_FIELD_REQUIRED
        ) {
          results.push({
            row: rowNumber,
            email: rawEmail,
            status: 'error',
            error_code: 'LOCAL_FIELD_REQUIRED',
            error_message: `El rol ${role} requiere local_field_id`,
          });
        } else if (
          err instanceof AppForbiddenException &&
          err.code === ErrorCode.ADMIN_USER_TERRITORY_OUT_OF_SCOPE
        ) {
          results.push({
            row: rowNumber,
            email: rawEmail,
            status: 'error',
            error_code: 'TERRITORY_OUT_OF_SCOPE',
            error_message:
              'Falta la unión o el campo local, o está fuera de tu territorio',
          });
        } else if (
          err instanceof AppBadRequestException &&
          BULK_TERRITORY_INVALID_CODES.has(err.code)
        ) {
          results.push({
            row: rowNumber,
            email: rawEmail,
            status: 'error',
            error_code: 'TERRITORY_INVALID',
            error_message:
              'country_id, union_id y local_field_id no existen o no coinciden entre sí',
          });
        } else if (err instanceof AppForbiddenException) {
          results.push({
            row: rowNumber,
            email: rawEmail,
            status: 'error',
            error_code: 'FORBIDDEN_ROLE_FOR_ACTOR',
            error_message:
              'El actor no tiene permiso para crear usuarios con ese rol',
          });
        } else {
          const message =
            err instanceof Error
              ? err.message.substring(0, 200)
              : 'Error interno desconocido';
          results.push({
            row: rowNumber,
            email: rawEmail,
            status: 'error',
            error_code: 'INTERNAL_ERROR',
            error_message: message,
          });
        }
        failed++;
      }
    }

    return {
      total: dataRows.length,
      succeeded,
      failed,
      results,
    };
  }

  /**
   * Build an in-memory .xlsx template buffer for bulk user upload.
   * Sheet "Usuarios": row 1 headers, row 2 example values.
   * Sheet "Roles permitidos": ONLY the role slugs the calling actor is
   * authorized to assign (filtered by `ROLE_HIERARCHY`, see
   * `common/authorization/user-role-tiers.ts`). This prevents
   * confusion where a Local-Field assistant sees admin/director-dia in the
   * reference sheet but cannot actually create them.
   */
  async getBulkTemplateBuffer(actorId: string): Promise<Buffer> {
    const allowedRoles = await this.getAllowedTargetRolesForActor(actorId);
    return this.buildBulkTemplateBuffer(allowedRoles);
  }

  /**
   * Static label map for global role slugs. Keep in sync with frontend
   * `role-labels.ts` and DB seeds.
   */
  private static readonly ROLE_LABELS_ES: Record<string, string> = {
    user: 'Usuario',
    coordinator: 'Coordinador',
    [GlobalRole.ZONE_COORDINATOR]: 'Coordinador de Zona',
    [GlobalRole.GENERAL_COORDINATOR]: 'Coordinador General',
    pastor: 'Pastor',
    [GlobalRole.ASSISTANT_LF]: 'Secretario de Campo Local',
    [GlobalRole.DIRECTOR_LF]: 'Director de Campo Local',
    [GlobalRole.ASSISTANT_UNION]: 'Secretario de Unión',
    [GlobalRole.DIRECTOR_UNION]: 'Director de Unión',
    [GlobalRole.ASSISTANT_DIA]: 'Secretario de División',
    [GlobalRole.DIRECTOR_DIA]: 'Director de División',
    admin: 'Administrador',
  };

  /**
   * Pure builder used by both the public actor-scoped entrypoint and tests.
   */
  private buildBulkTemplateBuffer(allowedRoles: string[]): Buffer {
    const XLSX = loadXlsx();
    const wb = XLSX.utils.book_new();

    // Pick an example role the actor can actually use. Default to 'user'
    // since every authorized tier can create T5 base roles.
    const exampleRole = allowedRoles.includes(GlobalRole.USER)
      ? 'user'
      : (allowedRoles[0] ?? 'user');

    const usersData = [
      [
        'email',
        'name',
        'paternal_last_name',
        'maternal_last_name',
        'role',
        'country_id',
        'union_id',
        'local_field_id',
      ],
      ['juan@ejemplo.com', 'Juan', 'Pérez', 'López', exampleRole, 1, 12, 34],
    ];

    const usersSheet = XLSX.utils.aoa_to_sheet(usersData);
    XLSX.utils.book_append_sheet(wb, usersSheet, 'Usuarios');

    // `requiere_campo_local`: 'si' when the role cannot be created without
    // local_field_id (published to the admin as local_field_required_roles).
    const rolesData: Array<[string, string, string]> = [
      ['slug', 'etiqueta', 'requiere_campo_local'],
    ];
    for (const slug of allowedRoles) {
      const label = AdminUsersService.ROLE_LABELS_ES[slug] ?? slug;
      rolesData.push([
        slug,
        label,
        this.roleRequiresLocalField(slug) ? 'si' : 'no',
      ]);
    }

    const rolesSheet = XLSX.utils.aoa_to_sheet(rolesData);
    XLSX.utils.book_append_sheet(wb, rolesSheet, 'Roles permitidos');

    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  }

  private resolveClubAssignment(
    assignment: ClubAssignmentRecord,
  ): AdminUserDetail['club_assignments'][number]['club'] {
    if (assignment.club_sections) {
      const typeName =
        assignment.club_sections.club_types?.name?.toLowerCase() ?? '';
      let type: 'adventurers' | 'pathfinders' | 'master_guides' = 'pathfinders';
      if (typeName.includes('aventurero') || typeName.includes('adventurer')) {
        type = 'adventurers';
      } else if (
        typeName.includes('guía') ||
        typeName.includes('master') ||
        typeName.includes('guild')
      ) {
        type = 'master_guides';
      }

      return {
        type,
        instance_id: assignment.club_sections.club_section_id,
        club: assignment.club_sections.clubs,
      };
    }

    return null;
  }
}
