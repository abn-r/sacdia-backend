import {
  forwardRef,
  Injectable,
  Inject,
  Logger,
  Optional,
} from '@nestjs/common';
import {
  AppNotFoundException,
  AppUnauthorizedException,
} from '../errors/app.exception';
import { ErrorCode } from '../errors/error-codes';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { PrismaService } from '../../prisma/prisma.service';
import {
  actorCanAccessHierarchyScope,
  resolveActorTerritoryScope,
} from '../authorization/actor-territory-scope';
import {
  InstitutionalHierarchyService,
  type HierarchyContext,
} from './institutional-hierarchy.service';
import {
  ECCLESIASTICAL_YEAR_TIMEZONE,
  EcclesiasticalYearService,
  ecclesiasticalCalendarRevision,
  type EcclesiasticalYear,
} from './ecclesiastical-year.service';
import { ClubCycleReadinessService } from './club-cycle-readiness.service';
import { forgetInRequest, memoizeInRequest } from '../context/request-memo';
import { toDateValue } from '../age/age.util';
import { CLOCK, type Clock } from '../clock/clock';
import {
  type BusinessDate,
  ZonedBusinessTimeService,
} from '../clock/zoned-business-time.service';
import { TemporalContextFactory } from '../clock/temporal-context.factory';
import { ClubAssignmentEffectivityPolicy } from '../authorization/club-assignment-effectivity.policy';
import { toTemporalLocalField } from '../authorization/club-assignment-temporal';
import { GlobalRole } from '../authorization/roles';
import { NotificationsService } from '../../notifications/notifications.service';

export const CANONICAL_CLUB_ASSIGNMENT_ORDER = [
  { start_date: 'desc' as const },
  { assignment_id: 'asc' as const },
];

export type AuthorizationScopeNode = {
  id: number | string;
  name?: string | null;
};

export type AuthorizationTerritoryScope = {
  division?: AuthorizationScopeNode;
  country?: AuthorizationScopeNode;
  union?: AuthorizationScopeNode;
  local_field?: AuthorizationScopeNode;
};

export type GlobalAuthorizationGrant = {
  role_name: string;
  permissions: string[];
  scope: AuthorizationTerritoryScope;
};

export type ClubAuthorizationGrant = {
  assignment_id: string;
  role_name: string;
  permissions: string[];
  operational: boolean;
  ecclesiastical_year_id: number;
  club: {
    club_id: number;
    club_name: string;
  };
  section: {
    club_section_id: number;
    club_type_id: number;
    club_type_name?: string | null;
  };
  scope: AuthorizationTerritoryScope;
  status: string;
  start_date?: Date | null;
  end_date?: Date | null;
  expires_at?: Date | null;
};

export type EffectiveClubAuthorization = {
  assignment_id: string;
  role_name: string;
  club: {
    club_id: number;
    club_name: string;
  };
  section: {
    club_section_id: number;
    club_type_id: number;
    club_type_name?: string | null;
  };
};

export type AuthorizationSnapshot = {
  grants: {
    global_roles: GlobalAuthorizationGrant[];
    club_assignments: ClubAuthorizationGrant[];
    /** Direct user grants from users_permissions (not role-derived). */
    direct_permissions: string[];
  };
  active_assignment: {
    assignment_id: string | null;
  };
  effective: {
    permissions: string[];
    scope: {
      global: AuthorizationTerritoryScope;
      club: EffectiveClubAuthorization | null;
    };
  };
};

export type LegacyAssignmentContext = {
  assignment_id: string;
  role_name: string;
  club_section_id: number;
  club_type_id: number;
  club_id: number;
  club_name: string;
  club_type: string | null;
};

export type ResolvedAuthorizationProfile = {
  profile: {
    user_id: string;
    email: string | null;
    name: string | null;
    paternal_last_name: string | null;
    maternal_last_name: string | null;
    gender: string | null;
    birthday: Date | null;
    baptism: boolean;
    baptism_date: Date | null;
    blood: string | null;
    user_image: string | null;
    country_id: number | null;
    union_id: number | null;
    local_field_id: number | null;
    created_at: Date;
  };
  post_register_complete: boolean;
  authorization: AuthorizationSnapshot;
  legacy: {
    roles: string[];
    permissions: string[];
    club: {
      club_id: number;
      club_name: string;
      club_type: string | null;
    } | null;
    club_context: {
      active_assignment_id: string | null;
      active: LegacyAssignmentContext | null;
      available: LegacyAssignmentContext[];
    };
  };
};

type RolePermissionRecord = {
  permissions?: {
    permission_name?: string | null;
  } | null;
};

type ClubHierarchyRecord = {
  club_id: number;
  name: string | null;
  local_fields?: {
    local_field_id: number;
    name: string | null;
    unions?: {
      union_id: number;
      name: string | null;
      countries?: {
        country_id: number;
        name: string | null;
      } | null;
    } | null;
  } | null;
};

type ClubAssignmentRecord = {
  assignment_id: string;
  ecclesiastical_year_id: number;
  active: boolean;
  status: string | null;
  start_date: Date;
  end_date: Date | null;
  expires_at: Date | null;
  roles: {
    role_name: string;
    role_permissions: RolePermissionRecord[];
  };
  club_sections?: {
    club_section_id: number;
    club_type_id: number;
    club_types?: { name: string | null } | null;
    clubs?: ClubHierarchyRecord | null;
  } | null;
};

/**
 * Cache key for a user's resolved authorization context.
 * Versioned so deployments can bypass stale snapshots produced by older
 * authorization-resolution semantics. v9 (family Phase 4): cached permission
 * name sets carried `legal_representative:*`, renamed to `guardianship:*`.
 */
export const AUTH_CONTEXT_CACHE_KEY = (userId: string): string =>
  `auth:context:v9:${userId}`;

const LEGACY_AUTH_CONTEXT_CACHE_KEY = (userId: string): string =>
  `auth:context:${userId}`;

const PREVIOUS_AUTH_CONTEXT_CACHE_KEYS = (userId: string): string[] => [
  `auth:context:v8:${userId}`,
  `auth:context:v7:${userId}`,
  `auth:context:v6:${userId}`,
  `auth:context:v5:${userId}`,
  `auth:context:v4:${userId}`,
  `auth:context:v3:${userId}`,
  `auth:context:v2:${userId}`,
  LEGACY_AUTH_CONTEXT_CACHE_KEY(userId),
];

/**
 * TTL for user authorization context — 5 minutes in milliseconds.
 * Auth context changes infrequently (role/assignment mutations are rare),
 * so a mid-range TTL balances freshness with DB load reduction.
 */
const AUTH_CONTEXT_TTL_MS = 300_000; // 5 minutes

const CLUB_SCOPE_SELECT = {
  club_id: true,
  name: true,
  local_fields: {
    select: {
      local_field_id: true,
      name: true,
      timezone: true,
      unions: {
        select: {
          union_id: true,
          name: true,
          countries: {
            select: {
              country_id: true,
              name: true,
            },
          },
        },
      },
    },
  },
} as const;

type AuthContextCacheEnvelope = {
  calendarRevision: string;
  payload: ResolvedAuthorizationProfile;
};

/**
 * Optional date read back from the cache. `undefined` means "unreadable" (the
 * whole entry is then discarded); `null` stays null.
 */
function reviveOptionalDate(value: unknown): Date | null | undefined {
  if (value === null || value === undefined) {
    return null;
  }
  return toDateValue(value as Date | string) ?? undefined;
}

/**
 * The Redis store (Keyv) serializes the payload as JSON, so every `Date` of a
 * cache HIT comes back as an ISO string. Callers rely on real Dates
 * (`ageToday(profile.birthday)`, `expires_at.getTime()`), so turn them back
 * into Dates here, once, at the cache boundary. Returns null when a date is
 * unreadable: the caller then treats the entry as a miss and reloads it.
 */
export function reviveCachedAuthorizationProfile(
  payload: ResolvedAuthorizationProfile,
): ResolvedAuthorizationProfile | null {
  if (!payload?.profile || !payload.authorization?.grants) {
    return null;
  }
  const birthday = reviveOptionalDate(payload.profile.birthday);
  const baptismDate = reviveOptionalDate(payload.profile.baptism_date);
  const createdAt = toDateValue(payload.profile.created_at);
  if (birthday === undefined || baptismDate === undefined || !createdAt) {
    return null;
  }

  const clubAssignments: ClubAuthorizationGrant[] = [];
  for (const grant of payload.authorization.grants.club_assignments ?? []) {
    const startDate = reviveOptionalDate(grant.start_date);
    const endDate = reviveOptionalDate(grant.end_date);
    const expiresAt = reviveOptionalDate(grant.expires_at);
    if (
      startDate === undefined ||
      endDate === undefined ||
      expiresAt === undefined
    ) {
      return null;
    }
    clubAssignments.push({
      ...grant,
      ...('start_date' in grant ? { start_date: startDate } : {}),
      ...('end_date' in grant ? { end_date: endDate } : {}),
      ...('expires_at' in grant ? { expires_at: expiresAt } : {}),
    });
  }

  return {
    ...payload,
    profile: {
      ...payload.profile,
      birthday,
      baptism_date: baptismDate,
      created_at: createdAt,
    },
    authorization: {
      ...payload.authorization,
      grants: {
        ...payload.authorization.grants,
        club_assignments: clubAssignments,
      },
    },
  };
}

@Injectable()
export class AuthorizationContextService {
  private readonly logger = new Logger(AuthorizationContextService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly hierarchy: InstitutionalHierarchyService,
    private readonly ecclesiasticalYear: EcclesiasticalYearService,
    private readonly clubCycleReadiness: ClubCycleReadinessService,
    private readonly zonedBusinessTime: ZonedBusinessTimeService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    private readonly assignmentEffectivity: ClubAssignmentEffectivityPolicy,
    private readonly temporalContexts: TemporalContextFactory,
    // Optional + forwardRef: NotificationsService injects this service too,
    // and several specs build the service without it.
    @Optional()
    @Inject(forwardRef(() => NotificationsService))
    private readonly notifications?: NotificationsService,
  ) {}

  /**
   * Invalidate the cached authorization context for a specific user.
   * Call this whenever a user's roles, global permissions, or club assignments
   * are mutated so that the next request reflects the updated state.
   *
   * Mutation points that MUST call this method:
   *   - RbacService.assignPermissionToUser / removePermissionFromUser
   *   - GlobalUserRoleWriteService / RbacService.bootstrapAdmin
   *   - RbacService.assignPermissionsToRole / removePermissionFromRole / syncRolePermissions
   *     (affects all users that hold the modified role)
   *   - ClubsService.assignRole / updateRoleAssignment / removeRoleAssignment
   *   - MembershipRequestsService.approve / reject
   *   - RequestsService / PostRegistrationService when creating or mutating assignments
   */
  async invalidateUserAuthorizationCache(userId: string): Promise<void> {
    const keys = [
      AUTH_CONTEXT_CACHE_KEY(userId),
      ...PREVIOUS_AUTH_CONTEXT_CACHE_KEYS(userId),
    ];

    forgetInRequest(`auth-context:${userId}:`);
    for (const key of keys) {
      try {
        await this.cacheManager.del(key);
        this.logger.debug(`Auth context cache INVALIDATED — ${key}`);
      } catch (err) {
        this.logger.warn(
          `Auth context cache DEL fallido para "${key}": ${this.extractMessage(err)}`,
        );
      }
    }

    // Again: a read that ran during the DEL may have memoized the old value.
    forgetInRequest(`auth-context:${userId}:`);

    this.publishAuthorizationInvalidation(userId);
  }

  /**
   * Silent `authorization` push to the user's devices so the app re-reads
   * `GET /auth/me` (capabilities, territory, assignable roles). Fire-and-forget:
   * never awaited by the caller's response, never throws, a no-op when
   * NotificationsService is absent or the queue (Redis/BullMQ) is down.
   */
  private publishAuthorizationInvalidation(userId: string): void {
    if (!this.notifications) {
      return;
    }
    try {
      void this.notifications
        .sendSilentToUser({
          userId,
          resource: 'authorization',
          action: 'UPDATED',
          timestamp: this.clock.now().toISOString(),
        })
        .catch((err: unknown) => {
          this.logger.warn(
            `Authorization invalidation push fallido para ${userId}: ${this.extractMessage(err)}`,
          );
        });
    } catch (err) {
      this.logger.warn(
        `Authorization invalidation push fallido para ${userId}: ${this.extractMessage(err)}`,
      );
    }
  }

  /**
   * Loaded once per HTTP request. Every caller in the request gets the same
   * object: do not mutate it.
   */
  async resolveUserAuthorization(
    userId: string,
  ): Promise<ResolvedAuthorizationProfile> {
    return memoizeInRequest(`auth-context:${userId}:`, () =>
      this.loadUserAuthorization(userId),
    );
  }

  private async loadUserAuthorization(
    userId: string,
  ): Promise<ResolvedAuthorizationProfile> {
    const cacheKey = AUTH_CONTEXT_CACHE_KEY(userId);
    const currentYear = await this.resolveCurrentYearForAuthorization();
    const calendarRevision = currentYear
      ? ecclesiasticalCalendarRevision(currentYear)
      : 'none';

    try {
      const cached = await this.cacheManager.get<
        AuthContextCacheEnvelope | ResolvedAuthorizationProfile
      >(cacheKey);
      if (this.isFreshEnvelope(cached, calendarRevision)) {
        const revived = reviveCachedAuthorizationProfile(cached.payload);
        if (revived) {
          this.logger.debug(`Auth context cache HIT  — ${cacheKey}`);
          return revived;
        }
        this.logger.warn(
          `Auth context cache entry with unreadable dates ignored — ${cacheKey}`,
        );
      }
    } catch (err) {
      this.logger.warn(
        `Auth context cache GET fallido para "${cacheKey}": ${this.extractMessage(err)}`,
      );
    }

    this.logger.debug(`Auth context cache MISS — ${cacheKey}`);

    const user = await this.prisma.users.findUnique({
      where: { user_id: userId },
      select: {
        user_id: true,
        email: true,
        name: true,
        paternal_last_name: true,
        maternal_last_name: true,
        gender: true,
        birthday: true,
        baptism: true,
        baptism_date: true,
        blood: true,
        user_image: true,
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
            name: true,
          },
        },
        users_pr: {
          select: {
            complete: true,
            active_club_assignment_id: true,
          },
        },
        users_roles: {
          where: {
            active: true,
            roles: {
              active: true,
              role_category: 'GLOBAL',
            },
          },
          select: {
            roles: {
              select: {
                role_name: true,
                role_permissions: {
                  where: { active: true },
                  select: {
                    permissions: {
                      select: {
                        permission_name: true,
                      },
                    },
                  },
                },
              },
            },
          },
        },
        club_role_assignments: {
          where: { active: true },
          orderBy: CANONICAL_CLUB_ASSIGNMENT_ORDER,
          select: {
            assignment_id: true,
            ecclesiastical_year_id: true,
            active: true,
            status: true,
            start_date: true,
            end_date: true,
            expires_at: true,
            roles: {
              select: {
                role_name: true,
                role_permissions: {
                  where: { active: true },
                  select: {
                    permissions: {
                      select: {
                        permission_name: true,
                      },
                    },
                  },
                },
              },
            },
            club_sections: {
              select: {
                club_section_id: true,
                club_type_id: true,
                club_types: { select: { name: true } },
                clubs: { select: CLUB_SCOPE_SELECT },
              },
            },
          },
        },
        users_permissions: {
          where: {
            active: true,
            permissions: { active: true },
          },
          select: {
            permissions: {
              select: {
                permission_name: true,
              },
            },
          },
        },
      },
    });

    if (!user) {
      throw new AppUnauthorizedException(ErrorCode.AUTH_CONTEXT_USER_NOT_FOUND);
    }

    const globalScope = await this.buildUserScope(user);
    const globalGrants = user.users_roles.map((record) => ({
      role_name: record.roles.role_name,
      permissions: this.collectPermissionNames(record.roles.role_permissions),
      scope: globalScope,
    }));

    const currentYearId = currentYear?.year_id ?? null;
    const clubIds = (user.club_role_assignments ?? [])
      .map((assignment) => assignment.club_sections?.clubs?.club_id)
      .filter((id): id is number => id != null);
    const cycleReady =
      currentYearId != null
        ? await this.clubCycleReadiness.readinessByClub(clubIds, currentYearId)
        : new Map<number, boolean>();

    const clubGrants = (user.club_role_assignments ?? [])
      .map((assignment) =>
        this.buildClubGrant(assignment, currentYearId, cycleReady),
      )
      .filter((assignment): assignment is ClubAuthorizationGrant =>
        Boolean(assignment),
      );

    // Only status:'active' grants whose ecclesiastical_year_id matches the
    // current year are used for permission resolution and active context.
    // Grants from past/future years or with non-active status appear in
    // grants.club_assignments (with empty permissions) but do NOT contribute
    // to effective.permissions.
    const activeClubGrants = clubGrants.filter((grant) => grant.operational);

    const persistedActiveAssignmentId =
      user.users_pr?.active_club_assignment_id ?? null;
    const activeClubGrant =
      activeClubGrants.find(
        (assignment) =>
          assignment.assignment_id === persistedActiveAssignmentId,
      ) ??
      activeClubGrants[0] ??
      null;

    const globalPermissions = this.uniqueSorted(
      globalGrants.flatMap((grant) => grant.permissions),
    );
    const directPermissions = this.uniqueSorted(
      (user.users_permissions ?? [])
        .map((record) => record.permissions?.permission_name)
        .filter((name): name is string => Boolean(name)),
    );
    const effectivePermissions = this.uniqueSorted([
      ...globalPermissions,
      ...directPermissions,
      ...(activeClubGrant?.permissions ?? []),
    ]);

    const activeLegacyContext = activeClubGrant
      ? this.toLegacyAssignmentContext(activeClubGrant)
      : null;

    const result: ResolvedAuthorizationProfile = {
      profile: {
        user_id: user.user_id,
        email: user.email,
        name: user.name,
        paternal_last_name: user.paternal_last_name,
        maternal_last_name: user.maternal_last_name,
        gender: user.gender,
        birthday: user.birthday,
        baptism: user.baptism,
        baptism_date: user.baptism_date,
        blood: this.formatBloodType(user.blood),
        user_image: user.user_image,
        country_id: user.country_id,
        union_id: user.union_id,
        local_field_id: user.local_field_id,
        created_at: user.created_at,
      },
      post_register_complete: user.users_pr?.complete ?? false,
      authorization: {
        grants: {
          global_roles: globalGrants,
          club_assignments: clubGrants,
          direct_permissions: directPermissions,
        },
        active_assignment: {
          assignment_id: activeClubGrant?.assignment_id ?? null,
        },
        effective: {
          permissions: effectivePermissions,
          scope: {
            global: globalScope,
            club: activeClubGrant
              ? {
                  assignment_id: activeClubGrant.assignment_id,
                  role_name: activeClubGrant.role_name,
                  club: activeClubGrant.club,
                  section: activeClubGrant.section,
                }
              : null,
          },
        },
      },
      legacy: {
        roles: globalGrants.map((grant) => grant.role_name),
        permissions: this.uniqueSorted([
          ...globalPermissions,
          ...directPermissions,
        ]),
        club: activeClubGrant
          ? {
              club_id: activeClubGrant.club.club_id,
              club_name: activeClubGrant.club.club_name,
              club_type: activeClubGrant.section.club_type_name ?? null,
            }
          : null,
        club_context: {
          active_assignment_id: activeClubGrant?.assignment_id ?? null,
          active: activeLegacyContext,
          available: activeClubGrants.map((grant) =>
            this.toLegacyAssignmentContext(grant),
          ),
        },
      },
    };

    // ── Cache SET path ──────────────────────────────────────────────────────
    try {
      const ttlMs = this.cacheTtlMs(
        currentYear,
        user.club_role_assignments ?? [],
      );
      if (ttlMs > 0) {
        const envelope: AuthContextCacheEnvelope = {
          calendarRevision,
          payload: result,
        };
        await this.cacheManager.set(cacheKey, envelope, ttlMs);
        this.logger.debug(
          `Auth context cache SET  — ${cacheKey} (TTL ${ttlMs}ms)`,
        );
      }
    } catch (err) {
      this.logger.warn(
        `Auth context cache SET fallido para "${cacheKey}": ${this.extractMessage(err)}`,
      );
    }

    return result;
  }

  async hasAnyGlobalRole(
    userId: string,
    roleNames: string[],
  ): Promise<boolean> {
    const normalizedRequired = new Set(
      roleNames.map((roleName) => roleName.toLowerCase()),
    );
    const resolved = await this.resolveUserAuthorization(userId);

    return resolved.authorization.grants.global_roles.some((grant) =>
      normalizedRequired.has(grant.role_name.toLowerCase()),
    );
  }

  /**
   * Returns true if the user holds the `super-admin` global role.
   *
   * `super-admin` is the god-mode role in SACDIA: it bypasses every
   * role-based and territory-based restriction in the system.
   * This method is the single canonical check for that concept —
   * use it instead of inlining `hasAnyGlobalRole(userId, ['super-admin'])`
   * or checking `roleNames.has('super-admin')` directly on a snapshot.
   *
   * Delegates internally to `hasAnyGlobalRole`, which leverages the
   * existing auth-context cache (TTL 5 min), so repeated calls within
   * the same request window are cheap.
   */
  async isSuperAdmin(userId: string): Promise<boolean> {
    return this.hasAnyGlobalRole(userId, [GlobalRole.SUPER_ADMIN]);
  }

  /**
   * @param resolvedProfile - The caller's already-resolved profile, when the
   *   caller has it (e.g. PermissionsGuard), to skip resolving it again.
   */
  async canManageClub(
    userId: string,
    clubId: number,
    resolvedProfile?: ResolvedAuthorizationProfile,
  ): Promise<boolean> {
    const resolved =
      resolvedProfile ?? (await this.resolveUserAuthorization(userId));
    let clubScope: HierarchyContext;
    try {
      clubScope = await this.hierarchy.resolveCurrent({ clubId });
    } catch {
      return false;
    }

    return this.canAccessHierarchyScope(resolved, clubScope, 'current-write');
  }

  canAccessHierarchyScope(
    resolved: ResolvedAuthorizationProfile,
    scope: {
      division_id?: number | null;
      union_id?: number | null;
      local_field_id?: number | null;
    },
    _policy: 'current-write' | 'historical-read',
  ): boolean {
    return actorCanAccessHierarchyScope(
      resolveActorTerritoryScope(resolved),
      scope,
    );
  }

  async canReadHistoricalScope(
    userId: string,
    scope: HierarchyContext,
  ): Promise<boolean> {
    const resolved = await this.resolveUserAuthorization(userId);
    return this.canAccessHierarchyScope(resolved, scope, 'historical-read');
  }

  private async buildUserScope(user: {
    union_id?: number | null;
    local_field_id?: number | null;
    countries?: { country_id: number; name: string | null } | null;
    unions?: { union_id: number; name: string | null } | null;
    local_fields?: { local_field_id: number; name: string | null } | null;
  }): Promise<AuthorizationTerritoryScope> {
    const scope: AuthorizationTerritoryScope = {};

    const division = await this.resolveUserDivisionScope(user);
    if (division) {
      scope.division = division;
    }

    if (user.countries?.country_id) {
      scope.country = {
        id: user.countries.country_id,
        name: user.countries.name,
      };
    }

    if (user.unions?.union_id) {
      scope.union = {
        id: user.unions.union_id,
        name: user.unions.name,
      };
    }

    if (user.local_fields?.local_field_id) {
      scope.local_field = {
        id: user.local_fields.local_field_id,
        name: user.local_fields.name,
      };
    }

    return scope;
  }

  private async resolveUserDivisionScope(user: {
    union_id?: number | null;
    local_field_id?: number | null;
  }): Promise<AuthorizationScopeNode | null> {
    try {
      const hierarchy = user.local_field_id
        ? await this.hierarchy.resolveCurrent({
            localFieldId: user.local_field_id,
          })
        : user.union_id
          ? await this.hierarchy.resolveCurrent({ unionId: user.union_id })
          : null;

      if (!hierarchy?.division_id) {
        return null;
      }

      return {
        id: hierarchy.division_id,
        name: hierarchy.division_name ?? null,
      };
    } catch (err) {
      this.logger.warn(
        `No se pudo resolver division institucional del usuario: ${this.extractMessage(err)}`,
      );
      return null;
    }
  }

  private buildClubGrant(
    assignment: ClubAssignmentRecord,
    currentYearId: number | null,
    cycleReady: Map<number, boolean>,
  ): ClubAuthorizationGrant | null {
    if (assignment.status === 'designated') {
      return null;
    }

    const clubId = assignment.club_sections?.clubs?.club_id;
    const cycleAllows = clubId == null || cycleReady.get(clubId) !== false;

    const isOperational =
      assignment.status === 'active' &&
      this.isAssignmentEffective(assignment) &&
      currentYearId !== null &&
      assignment.ecclesiastical_year_id === currentYearId &&
      cycleAllows;

    const permissions = isOperational
      ? this.collectPermissionNames(assignment.roles.role_permissions)
      : [];

    if (assignment.club_sections?.clubs) {
      return {
        assignment_id: assignment.assignment_id,
        role_name: assignment.roles.role_name,
        permissions,
        operational: isOperational,
        ecclesiastical_year_id: assignment.ecclesiastical_year_id,
        club: {
          club_id: assignment.club_sections.clubs.club_id,
          club_name: assignment.club_sections.clubs.name ?? '',
        },
        section: {
          club_section_id: assignment.club_sections.club_section_id,
          club_type_id: assignment.club_sections.club_type_id,
          club_type_name: assignment.club_sections.club_types?.name ?? null,
        },
        scope: this.buildClubScope(assignment.club_sections.clubs),
        // Use 'inactive' as the null-safe fallback — null status is not active.
        status: assignment.status ?? 'inactive',
        start_date: assignment.start_date,
        end_date: assignment.end_date,
        expires_at: assignment.expires_at,
      };
    }

    return null;
  }

  private buildClubScope(
    club: ClubHierarchyRecord,
  ): AuthorizationTerritoryScope {
    const scope: AuthorizationTerritoryScope = {};
    const localField = club.local_fields;
    const union = localField?.unions;
    const country = union?.countries;

    if (country?.country_id) {
      scope.country = {
        id: country.country_id,
        name: country.name,
      };
    }

    if (union?.union_id) {
      scope.union = {
        id: union.union_id,
        name: union.name,
      };
    }

    if (localField?.local_field_id) {
      scope.local_field = {
        id: localField.local_field_id,
        name: localField.name,
      };
    }

    return scope;
  }

  private collectPermissionNames(records: RolePermissionRecord[]): string[] {
    return this.uniqueSorted(
      (records ?? [])
        .map((record) => record.permissions?.permission_name?.trim())
        .filter((permission): permission is string => Boolean(permission)),
    );
  }

  private uniqueSorted(values: string[]): string[] {
    return Array.from(new Set(values)).sort((left, right) =>
      left.localeCompare(right),
    );
  }

  /**
   * Maps the Prisma `blood_type` enum to its human display value.
   *
   * Prisma's `@map("A+")` only affects the underlying Postgres value;
   * the TypeScript client still returns the enum identifier
   * (`A_POSITIVE`, `O_NEGATIVE`, …). The mobile app expects the
   * display form (`"A+"`, `"O-"`).
   */
  private formatBloodType(value: string | null | undefined): string | null {
    if (!value) return null;
    const map: Record<string, string> = {
      A_POSITIVE: 'A+',
      A_NEGATIVE: 'A-',
      B_POSITIVE: 'B+',
      B_NEGATIVE: 'B-',
      AB_POSITIVE: 'AB+',
      AB_NEGATIVE: 'AB-',
      O_POSITIVE: 'O+',
      O_NEGATIVE: 'O-',
    };
    return map[value] ?? value;
  }

  private toLegacyAssignmentContext(
    assignment: ClubAuthorizationGrant,
  ): LegacyAssignmentContext {
    return {
      assignment_id: assignment.assignment_id,
      role_name: assignment.role_name,
      club_section_id: assignment.section.club_section_id,
      club_type_id: assignment.section.club_type_id,
      club_id: assignment.club.club_id,
      club_name: assignment.club.club_name,
      club_type: assignment.section.club_type_name ?? null,
    };
  }

  private extractMessage(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  private async resolveCurrentYearForAuthorization(): Promise<EcclesiasticalYear | null> {
    try {
      return await this.ecclesiasticalYear.getCurrentYear();
    } catch (err) {
      if (
        err instanceof AppNotFoundException &&
        err.code === ErrorCode.CLASS_ACTIVE_YEAR_NOT_FOUND
      ) {
        this.logger.warn(
          `No se encontró un año eclesiástico vigente; ninguna asignación de club otorgará permisos. ${this.extractMessage(err)}`,
        );
        return null;
      }
      throw err;
    }
  }

  private isFreshEnvelope(
    cached:
      | AuthContextCacheEnvelope
      | ResolvedAuthorizationProfile
      | null
      | undefined,
    calendarRevision: string,
  ): cached is AuthContextCacheEnvelope {
    if (cached == null || typeof cached !== 'object') {
      return false;
    }
    if (!('calendarRevision' in cached) || !('payload' in cached)) {
      return false;
    }
    return cached.calendarRevision === calendarRevision;
  }

  /**
   * Vigencia temporal del assignment (inicio, fin, expiracion) evaluada con la
   * fecha de negocio de SU Campo Local. Toda decision pasa por la policy.
   */
  private isAssignmentEffective(assignment: ClubAssignmentRecord): boolean {
    return this.assignmentEffectivity.isEffective(
      assignment,
      this.temporalContextFor(assignment),
    );
  }

  private temporalContextFor(assignment: ClubAssignmentRecord) {
    return this.temporalContexts.forLocalField(
      toTemporalLocalField(assignment.club_sections?.clubs?.local_fields),
    );
  }

  /**
   * TTL = min(base, fin del anio eclesiastico actual, proxima frontera
   * temporal (inicio/fin/expiracion) de cualquier assignment cargado).
   */
  private cacheTtlMs(
    currentYear: EcclesiasticalYear | null,
    assignments: ClubAssignmentRecord[],
  ): number {
    let ttl = this.yearBoundaryTtlMs(currentYear);
    const nowMs = this.clock.now().getTime();
    for (const assignment of assignments) {
      const boundary = this.assignmentEffectivity.nextBoundary(
        assignment,
        this.temporalContextFor(assignment),
      );
      if (boundary) {
        ttl = Math.min(ttl, boundary.getTime() - nowMs);
      }
    }
    return ttl;
  }

  private yearBoundaryTtlMs(currentYear: EcclesiasticalYear | null): number {
    if (currentYear == null) {
      return AUTH_CONTEXT_TTL_MS;
    }
    const endDate = currentYear.end_date
      .toISOString()
      .slice(0, 10) as BusinessDate;
    const boundary = this.zonedBusinessTime.startOfNextBusinessDate(
      endDate,
      ECCLESIASTICAL_YEAR_TIMEZONE,
    );
    const remaining = boundary.getTime() - this.clock.now().getTime();
    if (remaining <= 0) {
      return 0;
    }
    return Math.min(AUTH_CONTEXT_TTL_MS, remaining);
  }
}
