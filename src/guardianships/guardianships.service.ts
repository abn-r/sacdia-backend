import { Inject, HttpStatus, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ActingForCache } from '../auth/acting-for/acting-for.cache';
import {
  ageAt,
  ageToday,
  calendarDateIn,
  isBirthdayInFuture,
  parseCalendarDate,
} from '../common/age/age.util';
import {
  CountryAgePolicyService,
  type CountryAgePolicy,
} from '../common/age/country-age-policy.service';
import {
  AppBadRequestException,
  AppConflictException,
  AppException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { LegalService } from '../legal/legal.service';
import { FamilyFeatureFlagsService } from './family-feature-flags.service';
import { PrismaService } from '../prisma/prisma.service';
import type { SessionRequestContext } from '../better-auth/better-auth.service';
import type { CreateDependentDto } from './dto';
import {
  NOT_REVOKED,
  REACHABLE_FOR_GUARDIAN_LINK,
  VISIBLE_DEPENDENT,
  displayName,
  loadClubMemberships,
  type Db,
} from './guardianship-queries';
import {
  GUARDIAN_RELATIONSHIP_TYPE_NAMES,
  MAJORITY_RELEASE_FROZEN_REASON,
  MAX_DEPENDENTS_PER_GUARDIAN,
  MAX_LINKED_DEVICES_PER_DEPENDENT,
} from './guardianships.constants';
import type {
  DependentDetail,
  DependentGuardianEntry,
  DependentSummary,
  ReleasedHistory,
} from './guardianships.types';
import { GlobalRole } from '../common/authorization/roles';
import { withSignedPhoto } from '../common/services/member-photo';
import {
  FILE_STORAGE_SERVICE,
  type FileStorageService,
} from '../common/services/file-storage.service';

const SUMMARY_SELECT = {
  guardianship_id: true,
  dependent_user_id: true,
  is_primary: true,
  consent_status: true,
  verified_at: true,
  relationship_type: {
    select: { relationship_type_id: true, name: true },
  },
  dependent: {
    select: {
      // The signed form hangs on the dependent's consent row (the active
      // primary holder), so every guardian sees the same `evidence_uploaded`.
      guardianships_as_dependent: {
        where: { is_primary: true, is_test_data: false, ...NOT_REVOKED },
        take: 1,
        select: {
          guardianship_id: true,
          consent_status: true,
          consent_evidences: {
            where: { superseded_at: null, purged_at: null },
            select: { evidence_id: true },
            take: 1,
          },
        },
      },
      user_id: true,
      name: true,
      paternal_last_name: true,
      maternal_last_name: true,
      birthday: true,
      user_image: true,
      country_id: true,
      users_pr: { select: { complete: true } },
      dependent_profile: { select: { frozen_at: true } },
      account: { select: { id: true }, take: 1 },
      supervised_login: {
        select: {
          method: true,
          login_handle: true,
          origin: true,
          enabled_at: true,
          disabled_at: true,
        },
      },
    },
  },
} satisfies Prisma.guardianshipsSelect;

type SummaryRow = Prisma.guardianshipsGetPayload<{
  select: typeof SUMMARY_SELECT;
}>;

function isGuardianRelationshipTypeName(name: string): boolean {
  return (GUARDIAN_RELATIONSHIP_TYPE_NAMES as readonly string[]).includes(name);
}

function unprocessable(code: ErrorCode): AppException {
  return new AppException(code, HttpStatus.UNPROCESSABLE_ENTITY);
}

/**
 * Dependents: minors with a profile but no account, managed by one or more
 * guardians. Every state change bumps the acting-for epoch AFTER it commits so
 * a revoked or newly linked guardian is honored on the very next request.
 */
@Injectable()
export class GuardianshipsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly countryAgePolicy: CountryAgePolicyService,
    private readonly legalService: LegalService,
    private readonly actingForCache: ActingForCache,
    private readonly familyFlags: FamilyFeatureFlagsService,
    @Inject(FILE_STORAGE_SERVICE)
    private readonly fileStorage: FileStorageService,
  ) {}

  /**
   * The guardian must be an adult with a birthday. The policy is the
   * GUARDIAN's country policy (ruling A3): the dependent has no country yet.
   */
  async assertAdult(
    userId: string,
    db: Db = this.prisma,
  ): Promise<{ countryId: number | null; policy: CountryAgePolicy }> {
    const user = await db.users.findUnique({
      where: { user_id: userId },
      select: { birthday: true, country_id: true },
    });
    if (!user?.birthday) {
      throw unprocessable(ErrorCode.GUARDIANSHIP_GUARDIAN_BIRTHDAY_REQUIRED);
    }
    const policy = await this.countryAgePolicy.getPolicy(user.country_id);
    if (ageToday(user.birthday, policy.timeZone) < policy.ageOfMajority) {
      throw unprocessable(ErrorCode.GUARDIANSHIP_GUARDIAN_NOT_ADULT);
    }
    return { countryId: user.country_id, policy };
  }

  /**
   * "What the guardian is to the minor". Throws 400 when the row does not exist
   * or is inactive (INVALID) and 400 when it is a real catalog row whose name
   * is outside GUARDIAN_RELATIONSHIP_TYPE_NAMES, e.g. Esposa (NOT_ALLOWED).
   * The allowlist is by NAME: ids are random per environment.
   */
  async assertRelationshipType(
    relationshipTypeId: string,
    db: Db = this.prisma,
  ): Promise<void> {
    const found = await db.relationship_types.findFirst({
      where: { relationship_type_id: relationshipTypeId, active: true },
      select: { relationship_type_id: true, name: true },
    });
    if (!found) {
      throw new AppBadRequestException(
        ErrorCode.GUARDIANSHIP_RELATIONSHIP_TYPE_INVALID,
      );
    }
    if (!isGuardianRelationshipTypeName(found.name)) {
      throw new AppBadRequestException(
        ErrorCode.GUARDIANSHIP_RELATIONSHIP_TYPE_NOT_ALLOWED,
      );
    }
  }

  /**
   * Active catalog rows a guardian may pick, in allowlist order. Same item
   * shape as `GET /catalogs/relationship-types` (which does not localize).
   */
  async listGuardianRelationshipTypes(): Promise<
    {
      relationship_type_id: string;
      name: string;
      description: string | null;
    }[]
  > {
    const rows = await this.prisma.relationship_types.findMany({
      where: {
        active: true,
        name: { in: [...GUARDIAN_RELATIONSHIP_TYPE_NAMES] },
      },
      select: { relationship_type_id: true, name: true, description: true },
    });
    const order = (name: string) =>
      GUARDIAN_RELATIONSHIP_TYPE_NAMES.indexOf(
        name as (typeof GUARDIAN_RELATIONSHIP_TYPE_NAMES)[number],
      );
    return rows.sort((a, b) => order(a.name) - order(b.name));
  }

  // ---------------------------------------------------------------------------
  // Step 0: create a dependent
  // ---------------------------------------------------------------------------

  async createDependent(
    guardianId: string,
    dto: CreateDependentDto,
    context?: SessionRequestContext,
  ): Promise<DependentSummary> {
    // Stale legal versions first: cheapest check, and nothing was touched yet.
    const versions = {
      terms: dto.accepted_terms_version,
      privacy: dto.accepted_privacy_version,
    };
    this.legalService.assertCurrentVersions(versions);

    const { countryId, policy } = await this.assertAdult(guardianId);
    await this.assertRelationshipType(dto.relationship_type_id);

    const birthday = parseCalendarDate(dto.birthday);
    if (!birthday || isBirthdayInFuture(birthday, policy.timeZone)) {
      throw unprocessable(ErrorCode.GUARDIANSHIP_DEPENDENT_AGE_OUT_OF_RANGE);
    }
    const age = ageAt(birthday, calendarDateIn(policy.timeZone));
    if (age < 0 || age >= policy.ageOfMajority) {
      // Any minor can be created as a managed profile (Phase 3a): a 14-year-old
      // without an email gets a guardian-enabled handle login on top of it.
      throw unprocessable(ErrorCode.GUARDIANSHIP_DEPENDENT_AGE_OUT_OF_RANGE);
    }

    const dependentId = randomUUID();
    const now = new Date();

    await this.prisma.$transaction(async (tx) => {
      // Serialize concurrent creates of the same guardian so the limit holds.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`guardianships:create:${guardianId}`}))`;

      const activeDependents = await tx.guardianships.count({
        where: {
          guardian_user_id: guardianId,
          is_custodian: false,
          ...NOT_REVOKED,
          dependent: VISIBLE_DEPENDENT,
        },
      });
      if (activeDependents >= MAX_DEPENDENTS_PER_GUARDIAN) {
        throw new AppConflictException(
          ErrorCode.GUARDIANSHIP_DEPENDENT_LIMIT_REACHED,
        );
      }

      const userRole = await tx.roles.findFirst({
        where: { role_name: GlobalRole.USER, role_category: 'GLOBAL' },
        select: { role_id: true },
      });
      if (!userRole) {
        throw new AppBadRequestException(ErrorCode.AUTH_USER_ROLE_NOT_FOUND);
      }

      await tx.users.create({
        data: {
          user_id: dependentId,
          email: null,
          name: dto.name,
          paternal_last_name: dto.paternal_last_name,
          maternal_last_name: dto.maternal_last_name ?? null,
          birthday,
          country_id: countryId,
        },
      });
      await tx.users_pr.create({
        data: {
          user_id: dependentId,
          complete: false,
          profile_picture_complete: false,
          personal_info_complete: false,
          club_selection_complete: false,
        },
      });
      await tx.users_roles.create({
        data: { user_id: dependentId, role_id: userRole.role_id },
      });
      await tx.dependent_profiles.create({
        data: { user_id: dependentId, created_by_user_id: guardianId },
      });
      await tx.guardianships.create({
        data: {
          dependent_user_id: dependentId,
          guardian_user_id: guardianId,
          relationship_type_id: dto.relationship_type_id,
          is_primary: true,
          consent_status: 'pending',
          sworn_declaration_at: now,
        },
      });
      await this.legalService.recordOnBehalf(
        tx,
        dependentId,
        versions,
        guardianId,
        context,
      );
    });

    await this.actingForCache.bump(dependentId);
    return this.getSummaryForGuardian(guardianId, dependentId);
  }

  // ---------------------------------------------------------------------------
  // Reads
  // ---------------------------------------------------------------------------

  /**
   * People this guardian used to manage and who were released at majority
   * (Phase 4): rows revoked with reason `released`, newest first, at most 50.
   * Minimal by design: name, relationship, release date and whether an access
   * code can still be issued. No health, club, progress or contact data. The
   * name is hidden once the person was purged.
   */
  async listReleasedHistory(guardianId: string): Promise<ReleasedHistory> {
    const rows = await this.prisma.guardianships.findMany({
      where: {
        guardian_user_id: guardianId,
        consent_status: 'revoked',
        revoked_reason: 'released',
      },
      orderBy: { revoked_at: 'desc' },
      take: 50,
      select: {
        guardianship_id: true,
        dependent_user_id: true,
        revoked_at: true,
        relationship_type: { select: { name: true } },
        dependent: {
          select: {
            name: true,
            paternal_last_name: true,
            account: { select: { id: true }, take: 1 },
            supervised_login: { select: { user_id: true } },
            dependent_profile: {
              select: {
                released_at: true,
                release_completed_at: true,
                frozen_at: true,
                frozen_reason: true,
                purged_at: true,
              },
            },
          },
        },
      },
    });

    return {
      released: rows.map((row) => {
        const profile = row.dependent.dependent_profile;
        const purged = profile?.purged_at != null;
        const legacyFreeze =
          profile?.frozen_at != null &&
          profile.frozen_reason !== MAJORITY_RELEASE_FROZEN_REASON;
        const canIssue =
          !purged &&
          !legacyFreeze &&
          profile != null &&
          profile.release_completed_at == null &&
          row.dependent.account.length === 0 &&
          row.dependent.supervised_login === null;
        const name = displayName(row.dependent);
        return {
          guardianship_id: row.guardianship_id,
          dependent_user_id: row.dependent_user_id,
          display_name: purged || name === '' ? null : name,
          relationship_type_name: row.relationship_type?.name ?? null,
          released_at: (
            profile?.released_at ??
            row.revoked_at ??
            new Date(0)
          ).toISOString(),
          can_issue_claim: canIssue,
        };
      }),
    };
  }

  async listForGuardian(guardianId: string): Promise<{
    dependents: DependentSummary[];
    limits: { max_dependents: number; max_devices: number };
  }> {
    const rows = await this.prisma.guardianships.findMany({
      where: {
        guardian_user_id: guardianId,
        is_custodian: false,
        is_test_data: false,
        ...NOT_REVOKED,
        dependent: REACHABLE_FOR_GUARDIAN_LINK,
      },
      orderBy: { created_at: 'asc' },
      select: SUMMARY_SELECT,
    });
    // Phase 4 lazy window (flag on): between the country's local midnight and the
    // release cron a person of age is already independent, so the guardian list
    // drops them (the guardianship row is revoked a few hours later).
    const dropOfAge = this.familyFlags.isEnabled('majority_release');
    return {
      dependents: await this.buildSummaries(rows, { dropOfAge }),
      limits: {
        max_dependents: MAX_DEPENDENTS_PER_GUARDIAN,
        max_devices: MAX_LINKED_DEVICES_PER_DEPENDENT,
      },
    };
  }

  async getSummaryForGuardian(
    guardianId: string,
    dependentId: string,
  ): Promise<DependentSummary> {
    const row = await this.findGuardianRow(guardianId, dependentId);
    return (await this.buildSummaries([row]))[0];
  }

  async getDetailForGuardian(
    guardianId: string,
    dependentId: string,
  ): Promise<DependentDetail> {
    const row = await this.findGuardianRow(guardianId, dependentId);
    const [summary] = await this.buildSummaries([row]);

    const guardians = await this.prisma.guardianships.findMany({
      where: { dependent_user_id: dependentId, ...NOT_REVOKED },
      orderBy: { created_at: 'asc' },
      select: {
        guardianship_id: true,
        guardian_user_id: true,
        is_primary: true,
        is_custodian: true,
        consent_status: true,
        external_name: true,
        relationship_type: { select: { name: true } },
        guardian: { select: { name: true, paternal_last_name: true } },
        custodian_club: { select: { name: true } },
      },
    });

    return {
      ...summary,
      guardians: guardians.map((guardian): DependentGuardianEntry => ({
        guardianship_id: guardian.guardianship_id,
        user_id: guardian.guardian_user_id,
        display_name: guardian.is_custodian
          ? (guardian.custodian_club?.name ?? '')
          : guardian.guardian_user_id
            ? displayName(guardian.guardian)
            : (guardian.external_name ?? ''),
        relationship_type_name: guardian.relationship_type?.name ?? null,
        is_primary: guardian.is_primary,
        is_custodian: guardian.is_custodian,
        consent_status: guardian.consent_status as 'pending' | 'verified',
        is_me: guardian.guardian_user_id === guardianId,
      })),
    };
  }

  /**
   * 404 for strangers, revoked guardians, custodians, frozen and purged. A teen
   * frozen as `pending_guardian` stays reachable: its pending guardian links,
   * uploads the signed form and waits for the verification that thaws it.
   */
  private async findGuardianRow(
    guardianId: string,
    dependentId: string,
  ): Promise<SummaryRow> {
    const row = await this.prisma.guardianships.findFirst({
      where: {
        dependent_user_id: dependentId,
        guardian_user_id: guardianId,
        is_custodian: false,
        is_test_data: false,
        ...NOT_REVOKED,
        dependent: REACHABLE_FOR_GUARDIAN_LINK,
      },
      select: SUMMARY_SELECT,
    });
    if (!row) {
      throw new AppNotFoundException(ErrorCode.GUARDIANSHIP_NOT_FOUND);
    }
    return row;
  }

  private async buildSummaries(
    rows: SummaryRow[],
    options: { dropOfAge?: boolean } = {},
  ): Promise<DependentSummary[]> {
    if (rows.length === 0) return [];

    const memberships = await loadClubMemberships(
      this.prisma,
      rows.map((row) => row.dependent_user_id),
    );

    const policies = new Map<number | null, CountryAgePolicy>();
    for (const row of rows) {
      const countryId = row.dependent.country_id;
      if (!policies.has(countryId)) {
        policies.set(
          countryId,
          await this.countryAgePolicy.getPolicy(countryId),
        );
      }
    }

    // Paired phones still active, one grouped query for every dependent.
    const deviceCounts = new Map<string, number>();
    const deviceGroups = await this.prisma.linked_devices.groupBy({
      by: ['dependent_user_id'],
      where: {
        dependent_user_id: { in: rows.map((row) => row.dependent_user_id) },
        revoked_at: null,
      },
      _count: { _all: true },
    });
    for (const group of deviceGroups) {
      deviceCounts.set(group.dependent_user_id, group._count._all);
    }

    const consentReturns = await this.loadConsentReturns(rows);

    const visibleRows = options.dropOfAge
      ? rows.filter((row) => {
          const policy = policies.get(
            row.dependent.country_id,
          ) as CountryAgePolicy;
          return (
            !row.dependent.birthday ||
            ageToday(row.dependent.birthday, policy.timeZone) <
              policy.ageOfMajority
          );
        })
      : rows;

    const summaries = visibleRows.map((row) => {
      const { dependent } = row;
      const policy = policies.get(dependent.country_id) as CountryAgePolicy;
      const age = dependent.birthday
        ? ageToday(dependent.birthday, policy.timeZone)
        : null;
      const login = dependent.supervised_login;
      // A guardian-enabled login that was disabled hands the child back to the
      // guardian (acting resumes); every other account holder acts alone.
      const guardianManaged =
        dependent.account.length === 0 ||
        (login?.origin === 'guardian_enabled' && login.disabled_at !== null);
      return {
        user_id: dependent.user_id,
        name: dependent.name,
        paternal_last_name: dependent.paternal_last_name,
        maternal_last_name: dependent.maternal_last_name,
        birthday: dependent.birthday
          ? dependent.birthday.toISOString().slice(0, 10)
          : null,
        age,
        user_image: dependent.user_image,
        access_mode: guardianManaged ? 'guardian_managed' : 'supervised_login',
        supervised_login: login
          ? {
              method: login.method as 'email' | 'handle',
              // The handle is for VERIFIED guardians only.
              login_handle:
                row.consent_status === 'verified' ? login.login_handle : null,
              enabled_at: login.enabled_at
                ? login.enabled_at.toISOString()
                : null,
              disabled_at: login.disabled_at
                ? login.disabled_at.toISOString()
                : null,
            }
          : null,
        linked_devices_count: deviceCounts.get(row.dependent_user_id) ?? 0,
        age_milestone_reached:
          age !== null &&
          age >= policy.minSelfLoginAge &&
          age < policy.ageOfMajority &&
          dependent.account.length === 0 &&
          login === null,
        post_register_complete: dependent.users_pr?.complete ?? false,
        frozen: dependent.dependent_profile?.frozen_at != null,
        guardianship: {
          guardianship_id: row.guardianship_id,
          is_primary: row.is_primary,
          relationship_type: row.relationship_type,
          consent_status: row.consent_status as 'pending' | 'verified',
          verified_at: row.verified_at ? row.verified_at.toISOString() : null,
          evidence_uploaded:
            (dependent.guardianships_as_dependent[0]?.consent_evidences
              .length ?? 0) > 0,
          consent_return: consentReturns.get(row.dependent_user_id) ?? null,
        },
        club_membership: memberships.get(dependent.user_id) ?? null,
      } satisfies DependentSummary;
    });

    return Promise.all(
      summaries.map((summary) => withSignedPhoto(this.fileStorage, summary)),
    );
  }

  /**
   * The last time the club returned the signed form of each dependent. Only
   * while no other form is waiting and the consent is not verified.
   */
  private async loadConsentReturns(
    rows: SummaryRow[],
  ): Promise<Map<string, { reason: string; returned_at: string }>> {
    const dependentByConsentId = new Map<string, string>();
    for (const row of rows) {
      const consent = row.dependent.guardianships_as_dependent[0];
      if (
        consent &&
        consent.consent_status !== 'verified' &&
        consent.consent_evidences.length === 0
      ) {
        dependentByConsentId.set(
          consent.guardianship_id,
          row.dependent_user_id,
        );
      }
    }
    const result = new Map<string, { reason: string; returned_at: string }>();
    if (dependentByConsentId.size === 0) return result;

    const returns = await this.prisma.audit_logs.findMany({
      where: {
        entity_type: 'guardianship',
        entity_id: { in: [...dependentByConsentId.keys()] },
        action: 'consent_returned',
        result: 'succeeded',
      },
      orderBy: { created_at: 'desc' },
      select: { entity_id: true, changes: true, created_at: true },
    });
    for (const entry of returns) {
      const dependentId = dependentByConsentId.get(entry.entity_id);
      const changes = entry.changes as { reason?: unknown } | null;
      if (
        !dependentId ||
        result.has(dependentId) ||
        typeof changes?.reason !== 'string'
      ) {
        continue;
      }
      result.set(dependentId, {
        reason: changes.reason,
        returned_at: entry.created_at.toISOString(),
      });
    }
    return result;
  }
}
