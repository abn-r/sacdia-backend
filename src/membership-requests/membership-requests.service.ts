import { roleHolderAssignmentWhere } from '../rbac/role-holder-assignment';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  AppNotFoundException,
  AppConflictException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { ClubRoleEligibilityService } from '../club-role-eligibility/club-role-eligibility.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { ConsentGateService } from './consent-gate.service';
import { loadDeclaredAgeFacts } from './assignment-activation-gate';
import { verdictHasVerifyWork } from './consent-four-eyes';
import { ActingForCache } from '../auth/acting-for/acting-for.cache';
import { OnboardingModeService } from '../post-registration/onboarding/onboarding-mode.service';
import {
  FROZEN_PURGE_AFTER_DAYS,
  PENDING_GUARDIAN_FROZEN_REASON,
} from '../guardianships/guardianships.constants';
import {
  REACHABLE_FOR_GUARDIAN_LINK,
  lockDependentsAscending,
  NOT_REVOKED,
} from '../guardianships/guardianship-queries';
import {
  LINKED_DEVICE_REVOKER,
  type LinkedDeviceRevoker,
} from '../guardianships/linked-device-revoker.port';
import {
  addDays,
  effectiveMembershipExpiry,
  isMembershipRequestExpired,
  parsePendingTimeoutDays,
} from './membership-request-expiry';
import { ClubRole } from '../common/authorization/roles';
import { findSystemConfigValue } from '../common/reference-data/reference-data';
import { withSignedPhoto } from '../common/services/member-photo';
import { signingOncePerPhoto } from '../common/services/member-photo-signer';
import {
  FILE_STORAGE_SERVICE,
  type FileStorageService,
} from '../common/services/file-storage.service';

const MEMBERSHIP_REQUEST_REVIEWER_ROLES = [
  ClubRole.DIRECTOR,
  ClubRole.DEPUTY_DIRECTOR,
  ClubRole.SECRETARY,
  ClubRole.SECRETARY_TREASURER,
] as const;

/** What a pending-request list item carries of the requester and the role. */
const PENDING_REQUEST_INCLUDE = {
  users: {
    select: {
      user_id: true,
      name: true,
      email: true,
      paternal_last_name: true,
      maternal_last_name: true,
      user_image: true,
    },
  },
  roles: {
    select: {
      role_id: true,
      role_name: true,
    },
  },
} satisfies Prisma.club_role_assignmentsInclude;

/**
 * The requester of a pending request must not be a frozen or purged dependent:
 * those rows are dead data (a purged one has no name left) that nobody can
 * approve, verify or hand to a family. Adults and teens have no dependent
 * profile and pass.
 */
const LIVE_REQUESTER_WHERE = {
  users: {
    OR: [
      { dependent_profile: { is: null } },
      // A teen frozen as `pending_guardian` (never auto-deleted) stays in the
      // pending list: the director's consent verification is what thaws it.
      REACHABLE_FOR_GUARDIAN_LINK,
    ],
  },
} satisfies Prisma.club_role_assignmentsWhereInput;

/** Pending, live requests: the base of every pending-membership query. */
const PENDING_REQUESTS_WHERE = {
  status: 'pending',
  active: true,
  ...LIVE_REQUESTER_WHERE,
} satisfies Prisma.club_role_assignmentsWhereInput;

/**
 * Consent-only work: a minor who is ALREADY an active member and whose signed
 * form waits for verification. Not a membership request: approve/reject require
 * `pending` and cannot act on it. The DB prefilter keeps the read small; the
 * verify-work lookup stays the authority.
 */
const activeConsentWhere = () => ({
  ...roleHolderAssignmentWhere(),
  status: 'active',
  users: {
    AND: [
      { dependent_profile: { is: { purged_at: null } } },
      { OR: LIVE_REQUESTER_WHERE.users.OR },
      {
        guardianships_as_dependent: {
          some: {
            is_primary: true,
            is_test_data: false,
            ...NOT_REVOKED,
            // After the spread: NOT_REVOKED carries its own consent_status.
            consent_status: 'pending',
            consent_evidences: {
              some: { superseded_at: null, purged_at: null },
            },
          },
        },
      },
    ],
  } satisfies Prisma.usersWhereInput,
});

const isConsentOnly = (row: object): boolean =>
  (row as { status?: string | null }).status === 'active';

export type PendingMembershipRequestNotificationInput = {
  userId: string;
  clubSectionId: number;
  assignmentId: string;
};

type SectionPerson = { user_id: string; club_section_id?: number | null };

/** `rows` keeping the first per (person, section), minus those in `taken`. */
function withoutRepeated<T extends SectionPerson>(
  rows: T[],
  taken: ReadonlyArray<SectionPerson>,
): T[] {
  const key = (row: SectionPerson) => `${row.user_id}:${row.club_section_id}`;
  const seen = new Set(taken.map(key));
  return rows.filter((row) => {
    if (seen.has(key(row))) return false;
    seen.add(key(row));
    return true;
  });
}

const PENDING_TIMEOUT_CONFIG_KEY = 'membership.pending_timeout_days';

@Injectable()
export class MembershipRequestsService {
  private readonly logger = new Logger(MembershipRequestsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly authorizationContext: AuthorizationContextService,
    private readonly notificationsService: NotificationsService,
    private readonly roleEligibility: ClubRoleEligibilityService,
    private readonly consentGate: ConsentGateService,
    private readonly auditLogs: AuditLogsService,
    private readonly actingForCache: ActingForCache,
    @Inject(LINKED_DEVICE_REVOKER)
    private readonly deviceRevoker: LinkedDeviceRevoker,
    private readonly onboardingMode: OnboardingModeService,
    @Inject(FILE_STORAGE_SERVICE)
    private readonly fileStorage: FileStorageService,
  ) {}

  /**
   * List pending membership requests for a club section.
   *
   * Each item carries a `consent` block: `null` for adults, and for dependents
   * (minors without an account) the consent status, whether the signed form is
   * uploaded, who the guardians are and whether the CALLER (`viewerId`) may
   * verify it (`viewer_can_verify`, four-eyes). The blocks come from batched
   * reads for the whole page. `users.email` is null for dependents.
   *
   * `verifyOnly` (a reviewer who reaches the list with `consent:verify` but not
   * `club_members:approve` for this section: a coordinator, or a club role with
   * only that permission) narrows the list to the requests that have work for
   * them: a minor whose consent is pending verification AND has a current signed
   * form (the rows whose `viewer_can_verify` would be true for an unbarred
   * viewer, same predicate). Adults, verified consents, minors without a form
   * and self-registered teens nobody linked are left out. A viewer barred by
   * four-eyes (self_guardian / self_custodian) still sees the row, with the
   * block that says why. The list is not paginated, so there are no counts to
   * adjust: the array IS the filtered set.
   */
  async listPending(
    clubSectionId: number,
    viewerId: string,
    options: { verifyOnly?: boolean } = {},
  ) {
    const requests = await this.prisma.club_role_assignments.findMany({
      where: { club_section_id: clubSectionId, ...PENDING_REQUESTS_WHERE },
      include: PENDING_REQUEST_INCLUDE,
      orderBy: { created_at: 'asc' },
    });
    const consentOnly = await this.findActiveConsentRows(
      { club_section_id: clubSectionId },
      requests,
    );
    const ids = consentOnly.map((row) => row.assignment_id);
    const activeRows = ids.length
      ? await this.prisma.club_role_assignments.findMany({
          where: { assignment_id: { in: ids } },
          include: PENDING_REQUEST_INCLUDE,
          orderBy: { created_at: 'asc' },
        })
      : [];
    return this.presentPending([...requests, ...activeRows], viewerId, options);
  }

  /**
   * How many rows `listPending` returns for the section without `verifyOnly`:
   * the same two reads and the same one-row-per-person rule, without loading
   * the consent, age and expiry details of each request.
   */
  async countPending(clubSectionId: number): Promise<number> {
    const where = { club_section_id: clubSectionId };
    const [requests, consentRows] = await Promise.all([
      this.prisma.club_role_assignments.findMany({
        where: { ...where, ...PENDING_REQUESTS_WHERE },
        select: { user_id: true, club_section_id: true },
      }),
      this.readActiveConsentRows(where),
    ]);
    return requests.length + withoutRepeated(consentRows, requests).length;
  }

  /**
   * One row per (person, section) of consent-only work inside `where`, skipping
   * people who already have a pending request in that section (`pending`).
   */
  private async findActiveConsentRows(
    where: Prisma.club_role_assignmentsWhereInput,
    pending: ReadonlyArray<{
      user_id: string;
      club_section_id?: number | null;
    }>,
  ) {
    return withoutRepeated(await this.readActiveConsentRows(where), pending);
  }

  private readActiveConsentRows(where: Prisma.club_role_assignmentsWhereInput) {
    return this.prisma.club_role_assignments.findMany({
      where: { AND: [where, activeConsentWhere()] },
      select: {
        assignment_id: true,
        user_id: true,
        club_section_id: true,
        created_at: true,
      },
      orderBy: { created_at: 'asc' },
    });
  }

  /** Pending requests plus consent-only rows: the verify-work candidates. */
  private async findVerifyCandidates(clubSectionIds: number[]) {
    const where = { club_section_id: { in: clubSectionIds } };
    const pending = await this.prisma.club_role_assignments.findMany({
      where: { ...where, ...PENDING_REQUESTS_WHERE },
      select: {
        assignment_id: true,
        user_id: true,
        club_section_id: true,
        created_at: true,
      },
    });
    const consentOnly = await this.findActiveConsentRows(where, pending);
    return [...pending, ...consentOnly];
  }

  /**
   * Pending requests across the sections of `sectionWhere` (null = every
   * section): what `listPending` returns for each section without
   * `verifyOnly`, summed. Same base `where` as the list.
   */
  async countPendingInSections(
    sectionWhere: Prisma.club_sectionsWhereInput | null,
  ): Promise<number> {
    return (await this.pendingInSectionsStats(sectionWhere)).count;
  }

  /** Oldest request of `countPendingInSections`, from the same read. */
  async oldestPendingInSections(
    sectionWhere: Prisma.club_sectionsWhereInput | null,
  ): Promise<Date | null> {
    return (await this.pendingInSectionsStats(sectionWhere)).oldest;
  }

  /** Count and oldest creation date from ONE aggregate over the shared where. */
  async pendingInSectionsStats(
    sectionWhere: Prisma.club_sectionsWhereInput | null,
  ): Promise<{ count: number; oldest: Date | null }> {
    const { _count, _min } = await this.prisma.club_role_assignments.aggregate({
      where: this.pendingInSectionsWhere(sectionWhere),
      _count: { _all: true },
      _min: { created_at: true },
    });
    const consentOnly = await this.findActiveConsentRows(
      sectionWhere ? { club_sections: { is: sectionWhere } } : {},
      [],
    );
    let oldest = _min.created_at;
    for (const row of consentOnly) {
      if (!oldest || row.created_at < oldest) oldest = row.created_at;
    }
    return { count: _count._all + consentOnly.length, oldest };
  }

  private pendingInSectionsWhere(
    sectionWhere: Prisma.club_sectionsWhereInput | null,
  ) {
    return {
      ...PENDING_REQUESTS_WHERE,
      ...(sectionWhere ? { club_sections: { is: sectionWhere } } : {}),
    };
  }

  /**
   * `countPendingInSections` broken down by section: the same `where`, grouped
   * by `club_section_id`. Sections without pending requests are absent.
   */
  async countPendingBySection(
    sectionWhere: Prisma.club_sectionsWhereInput | null,
  ): Promise<Array<{ club_section_id: number; pending: number }>> {
    const groups = await this.prisma.club_role_assignments.groupBy({
      by: ['club_section_id'],
      where: {
        ...PENDING_REQUESTS_WHERE,
        ...(sectionWhere ? { club_sections: { is: sectionWhere } } : {}),
      },
      _count: { _all: true },
    });
    const tally = new Map<number, number>();
    for (const group of groups) {
      if (group.club_section_id === null) continue;
      tally.set(group.club_section_id, group._count._all);
    }
    const consentOnly = await this.findActiveConsentRows(
      sectionWhere ? { club_sections: { is: sectionWhere } } : {},
      [],
    );
    for (const row of consentOnly) {
      if (row.club_section_id === null) continue;
      tally.set(row.club_section_id, (tally.get(row.club_section_id) ?? 0) + 1);
    }
    return [...tally].map(([club_section_id, pending]) => ({
      club_section_id,
      pending,
    }));
  }

  /**
   * `countVerifyWorkAcrossSections` broken down by section: the same
   * candidates and verify-work lookup, tallied per `club_section_id`.
   */
  async countVerifyWorkBySection(
    clubSectionIds: number[],
  ): Promise<Array<{ club_section_id: number; pending: number }>> {
    if (clubSectionIds.length === 0) {
      return [];
    }
    const candidates = await this.findVerifyCandidates(clubSectionIds);
    const waitingSince = await this.consentGate.loadVerifyWorkSince(
      this.prisma,
      [...new Set(candidates.map((candidate) => candidate.user_id))],
    );
    const tally = new Map<number, number>();
    for (const candidate of candidates) {
      if (candidate.club_section_id === null) continue;
      if (!waitingSince.has(candidate.user_id)) continue;
      tally.set(
        candidate.club_section_id,
        (tally.get(candidate.club_section_id) ?? 0) + 1,
      );
    }
    return [...tally].map(([club_section_id, pending]) => ({
      club_section_id,
      pending,
    }));
  }

  /** Club and club type names of the given sections, for a picker label. */
  async sectionNames(
    clubSectionIds: number[],
  ): Promise<
    Map<number, { club_name: string | null; club_type_name: string | null }>
  > {
    if (clubSectionIds.length === 0) {
      return new Map();
    }
    const rows = await this.prisma.club_sections.findMany({
      where: { club_section_id: { in: clubSectionIds } },
      select: {
        club_section_id: true,
        clubs: { select: { name: true } },
        club_types: { select: { name: true } },
      },
    });
    return new Map(
      rows.map((row) => [
        row.club_section_id,
        {
          club_name: row.clubs?.name ?? null,
          club_type_name: row.club_types?.name ?? null,
        },
      ]),
    );
  }

  /**
   * Count-only variant of `listVerifyWorkAcrossSections`: the same candidate
   * read and the same verify-work lookup, without presenting any row. Equals
   * its `total` (pending REQUESTS, not distinct minors).
   */
  async countVerifyWorkAcrossSections(
    clubSectionIds: number[],
  ): Promise<number> {
    return (await this.verifyWorkAcrossSections(clubSectionIds)).count;
  }

  /**
   * Oldest verify work of `countVerifyWorkAcrossSections`: the earliest form
   * upload among the requests it counts (same candidates, same lookup).
   */
  async oldestVerifyWorkAcrossSections(
    clubSectionIds: number[],
  ): Promise<Date | null> {
    return (await this.verifyWorkAcrossSections(clubSectionIds)).oldest;
  }

  /** Count and oldest from ONE candidates read and ONE verify-work lookup. */
  async verifyWorkAcrossSections(
    clubSectionIds: number[],
  ): Promise<{ count: number; oldest: Date | null }> {
    const { candidates, waitingSince } =
      await this.loadVerifyWork(clubSectionIds);
    let count = 0;
    let oldest: Date | null = null;
    for (const candidate of candidates) {
      const since = waitingSince.get(candidate.user_id);
      if (!since) continue;
      count += 1;
      if (!oldest || since < oldest) oldest = since;
    }
    return { count, oldest };
  }

  /** Candidates and verify-work lookup shared by the count and the oldest. */
  private async loadVerifyWork(clubSectionIds: number[]): Promise<{
    candidates: Array<{ user_id: string }>;
    waitingSince: Map<string, Date>;
  }> {
    if (clubSectionIds.length === 0) {
      return { candidates: [], waitingSince: new Map() };
    }
    const candidates = await this.findVerifyCandidates(clubSectionIds);
    const waitingSince = await this.consentGate.loadVerifyWorkSince(
      this.prisma,
      [...new Set(candidates.map((candidate) => candidate.user_id))],
    );
    return { candidates, waitingSince };
  }

  /**
   * The consent queue of a reviewer who covers SEVERAL sections (a
   * coordinator): across `clubSectionIds`, exactly the requests the per-section
   * list shows a verify-only viewer (opción B: a minor whose consent is pending
   * verification AND has a current signed form; adults, verified consents and
   * minors without a form are left out; four-eyes barred rows stay, with the
   * block). Each item is the per-section list item (same presenter, same
   * `consent` block) plus `consent_form_uploaded_at`.
   *
   * Ordered by the upload of the current form, oldest first (the longest
   * waiting), then by request creation, then id. `total` and `by_section` count
   * the whole queue; `items` is the `limit`/`offset` page.
   *
   * NOTE: `total` and `by_section[].pending_consent_count` count pending
   * REQUESTS, not distinct minors. A minor with pending requests in two covered
   * sections appears (and counts) twice, while a single verification of that
   * minor's consent clears both.
   *
   * Bounded reads, whatever the number of sections: ONE lightweight read of the
   * pending requests of every section (ids only), the verify-work lookup for
   * those users (bounded, see loadVerifyWorkSince), then the page alone is read in full and goes
   * through the per-section presenter.
   */
  async listVerifyWorkAcrossSections(
    clubSectionIds: number[],
    viewerId: string,
    page: { limit: number; offset: number },
  ) {
    if (clubSectionIds.length === 0) {
      return { items: [], total: 0, by_section: [] };
    }

    const candidates = await this.findVerifyCandidates(clubSectionIds);
    const waitingSince = await this.consentGate.loadVerifyWorkSince(
      this.prisma,
      [...new Set(candidates.map((candidate) => candidate.user_id))],
    );

    const queue = candidates
      .filter((candidate) => waitingSince.has(candidate.user_id))
      .map((candidate) => ({
        ...candidate,
        formUploadedAt: waitingSince.get(candidate.user_id)!,
      }))
      .sort(
        (a, b) =>
          a.formUploadedAt.getTime() - b.formUploadedAt.getTime() ||
          a.created_at.getTime() - b.created_at.getTime() ||
          a.assignment_id.localeCompare(b.assignment_id),
      );

    const counts = new Map<number, number>();
    for (const entry of queue) {
      if (entry.club_section_id === null) continue;
      counts.set(
        entry.club_section_id,
        (counts.get(entry.club_section_id) ?? 0) + 1,
      );
    }
    const by_section = [...counts.entries()]
      .sort(([a], [b]) => a - b)
      .map(([club_section_id, pending_consent_count]) => ({
        club_section_id,
        pending_consent_count,
      }));

    const pageEntries = queue.slice(page.offset, page.offset + page.limit);
    if (pageEntries.length === 0) {
      return { items: [], total: queue.length, by_section };
    }

    const rows = await this.prisma.club_role_assignments.findMany({
      where: {
        assignment_id: {
          in: pageEntries.map((entry) => entry.assignment_id),
        },
        OR: [PENDING_REQUESTS_WHERE, activeConsentWhere()],
      },
      include: PENDING_REQUEST_INCLUDE,
    });
    const byId = new Map(rows.map((row) => [row.assignment_id, row]));
    const ordered = pageEntries
      .map((entry) => byId.get(entry.assignment_id))
      .filter((row): row is (typeof rows)[number] => row !== undefined);
    const uploadedAt = new Map(
      pageEntries.map((entry) => [entry.assignment_id, entry.formUploadedAt]),
    );

    // The per-section path decides what is shown (verifyOnly); a row whose
    // state changed between the reads simply drops out of this page.
    const items = (
      await this.presentPending(ordered, viewerId, { verifyOnly: true })
    ).map((item) => ({
      ...item,
      consent_form_uploaded_at: uploadedAt
        .get(item.assignment_id)!
        .toISOString(),
    }));
    return { items, total: queue.length, by_section };
  }

  /**
   * Turns pending request rows into list items: the `consent` block (batched
   * for the whole page), `effective_expires_at`, and, for `verifyOnly`, only
   * the rows with verify work (verdictHasVerifyWork). Shared by the
   * per-section list and the coordinator queue.
   */
  private async presentPending<
    T extends {
      user_id: string;
      created_at: Date;
      users?: { user_image?: string | null } | null;
    },
  >(requests: T[], viewerId: string, options: { verifyOnly?: boolean }) {
    const userIds = [...new Set(requests.map((request) => request.user_id))];
    const [consent, consentStates, timeoutDays, ageFacts] = await Promise.all([
      this.consentGate.loadConsentBlocks(this.prisma, userIds, viewerId),
      this.consentGate.loadDependentConsent(this.prisma, userIds),
      this.getPendingTimeoutDays(),
      loadDeclaredAgeFacts(this.prisma, userIds),
    ]);
    const visible = options.verifyOnly
      ? requests.filter((request) => {
          const block = consent.get(request.user_id);
          return block !== undefined && verdictHasVerifyWork(block);
        })
      : requests;
    const signer = signingOncePerPhoto(this.fileStorage);
    const signed = await Promise.all(
      visible.map(async (request) => ({
        ...request,
        users: await withSignedPhoto(signer, request.users),
      })),
    );
    return signed.map((request) => ({
      ...request,
      consent: consent.get(request.user_id) ?? null,
      // Age is self-declared: the approver sees the age (never the birthday)
      // and, for an adult with their own account, must confirm it on approve.
      declared_age: ageFacts.get(request.user_id)?.declaredAge ?? null,
      age_confirmation_required:
        ageFacts.get(request.user_id)?.confirmationRequired ?? false,
      // Additive: true for an active member with only the consent to verify.
      consent_only: isConsentOnly(request),
      // `expires_at` is the stored base timeout; this one applies the real
      // rule the cron uses (same helper). A membership never expires here.
      ...(isConsentOnly(request) ? { expires_at: null } : {}),
      effective_expires_at: isConsentOnly(request)
        ? null
        : effectiveMembershipExpiry({
            createdAt: request.created_at,
            timeoutDays,
            consent: consentStates.get(request.user_id),
          }).toISOString(),
    }));
  }

  /**
   * Approve a pending membership request.
   * Sets status to 'active' and clears expires_at.
   *
   * Uses an atomic updateMany with the status guard in the WHERE clause to
   * prevent TOCTOU races where concurrent approvals both pass a prior findFirst
   * check and both succeed.
   *
   * Dependents (users with a dependent_profiles row) can only be approved once
   * a guardian's consent is verified (409 MR_CONSENT_NOT_VERIFIED); the check
   * runs inside the transaction. A FROZEN or PURGED dependent is refused with
   * 404 MR_NOT_FOUND before any of that.
   *
   * Declared age: an adult with their own account has a self-declared age, so
   * the approver must pass `declaredAgeConfirmed: true` (409
   * MR_DECLARED_AGE_CONFIRMATION_REQUIRED otherwise, nothing activated). The
   * same predicate decides it in the pending list (`age_confirmation_required`).
   * Minors and dependents are never asked (the consent gate covers them).
   *
   * Audit trail: the schema has no approved_by_id / approved_at columns on
   * club_role_assignments, so the reviewer is recorded in audit_logs as
   * `membership_request.approved` (actor = reviewer); when the age had to be
   * confirmed the entry carries `declared_age` and `declared_age_confirmed`.
   */
  async approve(
    clubSectionId: number,
    assignmentId: string,
    approvedById: string,
    options: { declaredAgeConfirmed?: boolean } = {},
  ) {
    const { result, assignment, ageAudit } = await this.prisma.$transaction(
      async (tx) => {
        const pending = await tx.club_role_assignments.findFirst({
          where: {
            assignment_id: assignmentId,
            club_section_id: clubSectionId,
            status: 'pending',
            active: true,
          },
          select: { user_id: true, roles: { select: { role_name: true } } },
        });
        if (!pending) {
          // Nothing to activate here. NEVER fall through to the update: a row
          // re-pended after the read above (post-registration re-pends
          // rejected/expired rows) would match its WHERE and be activated
          // without the consent gate (verify 2c-r2 S-N1).
          const current = await tx.club_role_assignments.findUnique({
            where: { assignment_id: assignmentId },
          });
          return {
            result: { count: 0 },
            assignment: current,
            ageAudit: null,
          };
        }
        // A frozen or purged dependent is gone as far as the club is
        // concerned: nothing to approve, and no consent to look at.
        const requester = await tx.dependent_profiles.findUnique({
          where: { user_id: pending.user_id },
          select: { frozen_at: true, purged_at: true },
        });
        if (requester?.frozen_at || requester?.purged_at) {
          throw new AppNotFoundException(ErrorCode.MR_NOT_FOUND);
        }
        await this.consentGate.assertApprovable(tx, pending.user_id);
        // Self-declared age: the approver confirms it for adults with their own
        // account. Before anything is activated.
        const ageFacts = (
          await loadDeclaredAgeFacts(tx, [pending.user_id])
        ).get(pending.user_id);
        let ageAudit: { declared_age: number | null } | null = null;
        if (ageFacts?.confirmationRequired) {
          if (options.declaredAgeConfirmed !== true) {
            throw new AppConflictException(
              ErrorCode.MR_DECLARED_AGE_CONFIRMATION_REQUIRED,
            );
          }
          ageAudit = { declared_age: ageFacts.declaredAge };
        }
        await this.roleEligibility.assertAssignment({
          userId: pending.user_id,
          roleName: pending.roles.role_name,
          clubSectionId,
          db: tx,
        });
        // activation-gate: pending.user_id
        const result = await tx.club_role_assignments.updateMany({
          where: {
            assignment_id: assignmentId,
            club_section_id: clubSectionId,
            status: 'pending',
            active: true,
          },
          data: { status: 'active', expires_at: null, modified_at: new Date() },
        });
        const assignment = await tx.club_role_assignments.findUnique({
          where: { assignment_id: assignmentId },
        });
        if (result.count > 0) {
          if (!assignment) {
            throw new AppNotFoundException(ErrorCode.MR_NOT_FOUND);
          }
        }
        return { result, assignment, ageAudit };
      },
    );

    if (result.count === 0) {
      if (!assignment) {
        throw new AppNotFoundException(ErrorCode.MR_NOT_FOUND);
      }
      if (assignment.club_section_id !== clubSectionId) {
        throw new AppNotFoundException(ErrorCode.MR_NOT_FOUND);
      }
      throw new AppConflictException(ErrorCode.MR_ALREADY_PROCESSED);
    }
    // Unreachable (the transaction throws when it wrote without a row), but an
    // explicit check narrows the type on every compiler instead of `!`.
    if (!assignment) {
      throw new AppNotFoundException(ErrorCode.MR_NOT_FOUND);
    }

    await this.authorizationContext.invalidateUserAuthorizationCache(
      assignment.user_id,
    );

    this.recordReviewAudit(
      'approved',
      assignment,
      approvedById,
      ageAudit ? { ...ageAudit, declared_age_confirmed: true } : undefined,
    );

    this.emitRealtimeInvalidation(
      assignment.club_section_id,
      assignment.assignment_id,
      'UPDATED',
      approvedById,
    );

    return assignment;
  }

  /**
   * Reject a pending membership request.
   * Sets status to 'rejected', clears expires_at, and stores optional reason.
   *
   * Uses an atomic updateMany with the status guard in the WHERE clause to
   * prevent TOCTOU races where concurrent rejections both pass a prior findFirst
   * check and both succeed.
   *
   * Audit trail: the reviewer is recorded in audit_logs as
   * `membership_request.rejected` (actor = reviewer); club_role_assignments has
   * no rejected_by_id / rejected_at columns.
   */
  async reject(
    clubSectionId: number,
    assignmentId: string,
    rejectedById: string,
    reason?: string,
  ) {
    const { result, assignment } = await this.prisma.$transaction(
      async (tx) => {
        const result = await tx.club_role_assignments.updateMany({
          where: {
            assignment_id: assignmentId,
            club_section_id: clubSectionId,
            status: 'pending',
            active: true,
          },
          data: {
            status: 'rejected',
            expires_at: null,
            rejection_reason: reason ?? null,
            modified_at: new Date(),
          },
        });
        const assignment = await tx.club_role_assignments.findUnique({
          where: { assignment_id: assignmentId },
        });
        if (result.count > 0) {
          if (!assignment) {
            throw new AppNotFoundException(ErrorCode.MR_NOT_FOUND);
          }
        }
        return { result, assignment };
      },
    );

    if (result.count === 0) {
      if (!assignment) {
        throw new AppNotFoundException(ErrorCode.MR_NOT_FOUND);
      }
      if (assignment.club_section_id !== clubSectionId) {
        throw new AppNotFoundException(ErrorCode.MR_NOT_FOUND);
      }
      throw new AppConflictException(ErrorCode.MR_ALREADY_PROCESSED);
    }
    // Unreachable (the transaction throws when it wrote without a row), but an
    // explicit check narrows the type on every compiler instead of `!`.
    if (!assignment) {
      throw new AppNotFoundException(ErrorCode.MR_NOT_FOUND);
    }

    await this.authorizationContext.invalidateUserAuthorizationCache(
      assignment.user_id,
    );
    await this.reopenClubSelectionIfOrphaned(assignment.user_id);

    this.recordReviewAudit('rejected', assignment, rejectedById);

    this.emitRealtimeInvalidation(
      assignment.club_section_id,
      assignment.assignment_id,
      'DELETED',
      rejectedById,
    );

    return assignment;
  }

  /**
   * Cancel the current user's pending request and reopen post-registration at
   * the club/section selection step. This is user-owned self-service, not an
   * administrative rejection.
   */
  /**
   * Cancels the user's pending membership request and reopens club selection.
   *
   * `preserveCompletion` (a `club_exempt` user, decided by the caller from the
   * onboarding mode WITHOUT the pending grants): their registration never
   * depended on a club, so only `club_selection_complete` and
   * `active_club_assignment_id` are reset and `complete` is never revoked.
   * Default (club users): registration reopens as before.
   */
  async cancelPendingForUser(
    userId: string,
    actorId: string,
    options: { preserveCompletion?: boolean } = {},
  ) {
    const now = new Date();

    const cancelledAssignment = await this.prisma.$transaction(async (tx) => {
      const pendingAssignment = await tx.club_role_assignments.findFirst({
        where: {
          user_id: userId,
          status: 'pending',
          active: true,
        },
        orderBy: { created_at: 'desc' },
      });

      if (!pendingAssignment) {
        throw new AppNotFoundException(ErrorCode.MR_NOT_FOUND);
      }

      const result = await tx.club_role_assignments.updateMany({
        where: {
          assignment_id: pendingAssignment.assignment_id,
          user_id: userId,
          status: 'pending',
          active: true,
        },
        data: {
          status: 'cancelled',
          active: false,
          expires_at: null,
          end_date: now,
          modified_at: now,
        },
      });

      if (result.count === 0) {
        throw new AppConflictException(ErrorCode.MR_ALREADY_PROCESSED);
      }

      await tx.users_pr.update({
        where: { user_id: userId },
        data: options.preserveCompletion
          ? {
              club_selection_complete: false,
              active_club_assignment_id: null,
            }
          : {
              club_selection_complete: false,
              complete: false,
              date_completed: null,
              active_club_assignment_id: null,
            },
      });

      return {
        ...pendingAssignment,
        status: 'cancelled',
        active: false,
        expires_at: null,
        end_date: now,
        modified_at: now,
      };
    });

    await this.authorizationContext.invalidateUserAuthorizationCache(userId);
    // users_pr.complete went back to false: the principal kind depends on it
    // (unknown-age restriction), so re-resolve it on the next request.
    await this.actingForCache.bump(userId);

    this.emitRealtimeInvalidation(
      cancelledAssignment.club_section_id,
      cancelledAssignment.assignment_id,
      'DELETED',
      actorId,
    );

    return cancelledAssignment;
  }

  /**
   * After a rejection or an expiry, a person left with no active club and no
   * other live request gets club selection back, the same reset a self-cancel
   * does (`cancelPendingForUser`): the app then opens step 3 again instead of a
   * home with no club and no way out. A `club_exempt` registration never
   * depended on a club, so it keeps `complete`.
   *
   * Runs after the review committed. Best effort and idempotent: a failure is
   * logged and never undoes the review. The orphan check runs inside the same
   * transaction as the reset, so a request sent meanwhile is not undone.
   * Returns true when it reopened.
   */
  private async reopenClubSelectionIfOrphaned(
    userId: string,
  ): Promise<boolean> {
    try {
      const preserveCompletion =
        (await this.onboardingMode.resolveModeWithoutPending(userId)) ===
        'club_exempt';
      const reopened = await this.prisma.$transaction(async (tx) => {
        const live = await tx.club_role_assignments.count({
          where: {
            user_id: userId,
            active: true,
            status: { in: ['active', 'pending'] },
          },
        });
        if (live > 0) return false;
        const result = await tx.users_pr.updateMany({
          where: { user_id: userId },
          data: preserveCompletion
            ? {
                club_selection_complete: false,
                active_club_assignment_id: null,
              }
            : {
                club_selection_complete: false,
                complete: false,
                date_completed: null,
                active_club_assignment_id: null,
              },
        });
        return result.count > 0;
      });
      if (reopened) {
        await this.authorizationContext.invalidateUserAuthorizationCache(
          userId,
        );
        // users_pr.complete may have gone back to false: the principal kind
        // depends on it, so re-resolve it on the next request.
        await this.actingForCache.bump(userId);
      }
      return reopened;
    } catch (error) {
      this.logger.warn(
        `Could not reopen club selection for ${userId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return false;
    }
  }

  async notifyNewRequestCreated(
    input: PendingMembershipRequestNotificationInput,
  ): Promise<void> {
    const consentPending = await this.hasConsentPending(input.userId);
    void this.notificationsService
      .sendToSectionRole(
        input.clubSectionId,
        [...MEMBERSHIP_REQUEST_REVIEWER_ROLES],
        consentPending
          ? 'Menor · consentimiento pendiente'
          : 'Nueva persona esperando aprobación',
        consentPending
          ? 'Hay una solicitud de un menor lista para revisar. Verifica la ficha de consentimiento firmada antes de aprobarla.'
          : 'Hay una solicitud de membresía lista para revisar en tu sección.',
        {
          type: 'membership_request_created',
          userId: input.userId,
          assignmentId: input.assignmentId,
          clubSectionId: String(input.clubSectionId),
        },
        'membership_requests:new_request',
      )
      .catch((error: unknown) => {
        this.logger.warn(
          `Membership request notification failed for assignment ${input.assignmentId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
  }

  /**
   * Is the requester a minor whose guardian consent is not verified yet? A
   * failed lookup only costs the specific copy, never the notification.
   */
  private async hasConsentPending(userId: string): Promise<boolean> {
    try {
      const consent = await this.consentGate.loadDependentConsent(this.prisma, [
        userId,
      ]);
      const state = consent.get(userId);
      return state !== undefined && state.verifiedAt === null;
    } catch (error) {
      this.logger.warn(
        `Consent lookup for the new-request notification failed (${userId}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return false;
    }
  }

  /**
   * Auto-expire stale pending requests.
   *
   * The base timeout comes from system_config (key
   * 'membership.pending_timeout_days', default 8 days). Dependents are the
   * exception (FP-40, rulings A1/A11):
   *  - guardian consent NOT verified: the request lives 30 days from creation;
   *  - consent verified: the clock restarts, i.e. the base timeout is measured
   *    from max(created_at, verified_at), so a request that waited weeks for the
   *    paper form is not expired the moment the director verifies it;
   *  - everybody else: the base timeout from creation, unchanged.
   *
   * Phase 3c (P3-A18, ruling 6): when the request of a CUSTODIAL minor expires
   * (a minor a director registered that no family claimed: club custody only,
   * no guardian, nothing else live) the minor is frozen on the Phase 2 schedule
   * (`frozen_at = now`, `purge_after = now + 90 days`, devices revoked) and the
   * purge cron removes it later (a custody-only person that holds an account is
   * a teen: it is frozen as `pending_guardian` instead, with no purge date, the
   * ruling of 2026-11-13). The dependent locks are taken BEFORE the bulk
   * write: approve locks the dependent and then writes the assignment, so the
   * opposite order could deadlock.
   */
  async expireStaleRequests(): Promise<number> {
    // Read live: this scheduled job expires requests and freezes dependents.
    const config = await this.prisma.system_config.findUnique({
      where: { config_key: PENDING_TIMEOUT_CONFIG_KEY },
      select: { config_value: true },
    });
    const timeoutDays = parsePendingTimeoutDays(config?.config_value);

    const now = new Date();
    const baseCutoff = addDays(now, -timeoutDays);

    const { count, userIds, frozenUserIds } = await this.prisma.$transaction(
      async (tx) => {
        // Nothing can expire before the base cutoff: dependents only get MORE time.
        const candidates = await tx.club_role_assignments.findMany({
          where: {
            status: 'pending',
            active: true,
            created_at: { lt: baseCutoff },
          },
          select: { assignment_id: true, user_id: true, created_at: true },
        });
        if (candidates.length === 0) {
          return {
            count: 0,
            userIds: [] as string[],
            frozenUserIds: [] as string[],
          };
        }

        const consent = await this.consentGate.loadDependentConsent(tx, [
          ...new Set(candidates.map(({ user_id }) => user_id)),
        ]);

        const expirable = candidates.filter(({ user_id, created_at }) =>
          isMembershipRequestExpired(
            {
              createdAt: created_at,
              timeoutDays,
              consent: consent.get(user_id),
            },
            now,
          ),
        );
        if (expirable.length === 0) {
          return {
            count: 0,
            userIds: [] as string[],
            frozenUserIds: [] as string[],
          };
        }

        // Dependents among the expiring requests, locked (ascending) before
        // anything is written.
        const lockedMinors = await this.lockExpiringDependents(
          tx,
          expirable.map(({ user_id }) => user_id),
        );

        const affected = await tx.club_role_assignments.updateManyAndReturn({
          where: {
            assignment_id: {
              in: expirable.map(({ assignment_id }) => assignment_id),
            },
            status: 'pending',
            active: true,
          },
          data: {
            status: 'expired',
            modified_at: new Date(),
          },
          select: { user_id: true },
        });
        const userIds = [...new Set(affected.map(({ user_id }) => user_id))];

        const frozenUserIds = await this.freezeAbandonedCustodialMinors(
          tx,
          lockedMinors.filter((id) => userIds.includes(id)),
          now,
        );
        return { count: affected.length, userIds, frozenUserIds };
      },
    );

    await Promise.all(
      userIds.map((userId) =>
        this.authorizationContext.invalidateUserAuthorizationCache(userId),
      ),
    );
    // A frozen custodial minor stays frozen: only the others get their club
    // selection back.
    for (const userId of userIds) {
      if (!frozenUserIds.includes(userId)) {
        await this.reopenClubSelectionIfOrphaned(userId);
      }
    }
    // After the commit; the bump never throws. A frozen minor stops resolving
    // as a managed dependent on its next request.
    await Promise.all(
      frozenUserIds.map((dependentId) => this.actingForCache.bump(dependentId)),
    );
    return count;
  }

  /**
   * Takes the advisory lock of every dependent among `userIds` (ascending id
   * order) and returns their ids. Adults have no profile and take no lock.
   */
  private async lockExpiringDependents(
    tx: Prisma.TransactionClient,
    userIds: string[],
  ): Promise<string[]> {
    const profiles = await tx.dependent_profiles.findMany({
      where: {
        user_id: { in: [...new Set(userIds)] },
        frozen_at: null,
        purged_at: null,
      },
      select: { user_id: true },
    });
    return lockDependentsAscending(
      tx,
      profiles.map(({ user_id }) => user_id),
    );
  }

  /**
   * Freezes the given dependents (already locked, their request just expired)
   * that nobody holds: exactly the club's custody row, no guardian of any kind
   * (a family claim in flight or a pending guardian counts as a guardian) and no
   * other pending or active membership. Returns the frozen ids.
   */
  private async freezeAbandonedCustodialMinors(
    tx: Prisma.TransactionClient,
    dependentIds: string[],
    now: Date,
  ): Promise<string[]> {
    if (dependentIds.length === 0) return [];

    const holders = await tx.guardianships.findMany({
      where: {
        dependent_user_id: { in: dependentIds },
        consent_status: { not: 'revoked' },
      },
      select: { dependent_user_id: true, is_custodian: true },
    });
    const stillMembers = new Set(
      (
        await tx.club_role_assignments.findMany({
          where: {
            user_id: { in: dependentIds },
            active: true,
            status: { in: ['pending', 'active'] },
          },
          select: { user_id: true },
        })
      ).map(({ user_id }) => user_id),
    );

    // A custody-only person that HOLDS an account is a teen: it is paused
    // (`pending_guardian`, never auto-deleted), not put on the purge schedule.
    const holdAccount = new Set(
      (
        await tx.account.findMany({
          where: { userId: { in: dependentIds } },
          select: { userId: true },
        })
      ).map(({ userId }) => userId),
    );

    const frozen: string[] = [];
    for (const dependentId of dependentIds) {
      const rows = holders.filter(
        (row) => row.dependent_user_id === dependentId,
      );
      const custodialOnly =
        rows.length > 0 && rows.every((row) => row.is_custodian);
      if (!custodialOnly || stillMembers.has(dependentId)) continue;

      await tx.dependent_profiles.updateMany({
        where: { user_id: dependentId, frozen_at: null, purged_at: null },
        data: holdAccount.has(dependentId)
          ? {
              frozen_at: now,
              frozen_reason: PENDING_GUARDIAN_FROZEN_REASON,
              purge_after: null,
            }
          : {
              frozen_at: now,
              purge_after: new Date(
                now.getTime() + FROZEN_PURGE_AFTER_DAYS * 24 * 60 * 60 * 1000,
              ),
            },
      });
      await this.deviceRevoker.revokeAllForDependent(
        tx,
        dependentId,
        'dependent_frozen',
      );
      frozen.push(dependentId);
    }
    return frozen;
  }

  private async getPendingTimeoutDays(): Promise<number> {
    const value = await findSystemConfigValue(
      this.prisma,
      PENDING_TIMEOUT_CONFIG_KEY,
    );
    return parsePendingTimeoutDays(value ?? undefined);
  }

  /**
   * Reviewer audit (FP-20): who approved/rejected, on whom, in which section.
   * a failing audit insert is logged and can never undo a review.
   */
  private recordReviewAudit(
    outcome: 'approved' | 'rejected',
    assignment: {
      assignment_id: string;
      user_id: string;
      club_section_id: number | null;
    },
    reviewerId: string,
    extraChanges?: Record<string, unknown>,
  ): void {
    void this.auditLogs
      .recordEvent({
        entity_type: 'membership_request',
        entity_id: assignment.assignment_id,
        action: outcome,
        actor_user_id: reviewerId,
        actor_kind: 'user',
        target_user_id: assignment.user_id,
        summary: `Solicitud de membresía ${outcome === 'approved' ? 'aprobada' : 'rechazada'}`,
        changes: {
          club_section_id: assignment.club_section_id,
          from_status: 'pending',
          to_status: outcome === 'approved' ? 'active' : 'rejected',
          ...(extraChanges ?? {}),
        },
      })
      .catch((error: unknown) => {
        this.logger.warn(
          `Review audit failed for assignment ${assignment.assignment_id}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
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
