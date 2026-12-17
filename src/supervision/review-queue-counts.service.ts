import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  actorHasCoordinatorPermission,
  clubSectionScopeWhere,
  isActorSectionScopeEmpty,
} from '../common/authorization/actor-section-scope';
import { GlobalRole } from '../common/authorization/roles';
import { GLOBAL_ROLE_ALIASES } from '../common/guards/global-role-aliases';
import {
  AuthorizationContextService,
  type ResolvedAuthorizationProfile,
} from '../common/services/authorization-context.service';
import { EcclesiasticalYearService } from '../common/services/ecclesiastical-year.service';
import { AdminCertificateBulkImportsService } from '../certificate-bulk-imports/admin-certificate-bulk-imports.service';
import { InstitutionalCertificateRequestsService } from '../certificate-bulk-imports/institutional-certificate-requests.service';
import { CertificationCloseoutService } from '../certifications/closeout/certification-closeout.service';
import { CertificationReviewService } from '../certifications/review/certification-review.service';
import { ClubEnrollmentReviewService } from '../club-enrollments/club-enrollment-review.service';
import { ActorSectionScopeService } from '../coordination/actor-section-scope.service';
import { EvidenceReviewService } from '../evidence-review/evidence-review.service';
import { AnnualFoldersService } from '../annual-folders/annual-folders.service';
import { HonorInstructorProposalsService } from '../honors/honor-instructor-proposals.service';
import { InvestitureAuthorizationRequestService } from '../investiture-requests/investiture-authorization-requests.service';
import { MembershipRequestsService } from '../membership-requests/membership-requests.service';
import { RequestsService } from '../requests/requests.service';
import { ServiceCredentialReviewService } from '../service-credentials/service-credential-review.service';
import type {
  MembershipPendingSectionDto,
  ReviewQueueCountsDto,
} from './dto/review-queue-counts.dto';

export type ReviewQueueKey = keyof ReviewQueueCountsDto;
export type ReviewQueueCounts = Record<ReviewQueueKey, number | null>;
/** ISO timestamp of the oldest pending item of each queue, null when none. */
export type ReviewQueueOldest = Record<ReviewQueueKey, string | null>;
export type ReviewQueueCountsWithOldest = {
  counts: ReviewQueueCounts;
  oldest: ReviewQueueOldest;
};
export type MembershipPendingSection = MembershipPendingSectionDto;

type MembershipReach =
  | {
      mode: 'approve';
      /** null: every section. */
      sectionWhere: Prisma.club_sectionsWhereInput | null;
    }
  | { mode: 'verify-only'; sectionIds: number[] };

type MembershipWork = () => Promise<{ count: number; oldest: Date | null }>;
type MembershipStats = (
  sectionWhere: Prisma.club_sectionsWhereInput | null,
) => Promise<{ count: number; oldest: Date | null }>;

/** `[key, allowed, count, oldest]`: both reads share the queue's `where`. */
type QueueEntry = [
  ReviewQueueKey,
  boolean,
  () => Promise<number>,
  () => Promise<Date | null>,
];

const APPROVE_MEMBERSHIP = 'club_members:approve';
const VERIFY_CONSENT = 'consent:verify';

/** `@ExactGlobalRoles` of the instructor proposals and bulk import trays. */
const FIELD_REVIEW_ROLES: readonly string[] = [
  GlobalRole.SUPER_ADMIN,
  GlobalRole.ADMIN,
  GlobalRole.ASSISTANT_ADMIN,
  GlobalRole.DIRECTOR_LF,
  GlobalRole.ASSISTANT_LF,
];

/** `@GlobalRoles(ADMIN, SUPER_ADMIN, COORDINATOR)` of the evidence review, aliases expanded. */
const EVIDENCE_REVIEW_ROLES: readonly string[] = [
  ...new Set(
    [GlobalRole.ADMIN, GlobalRole.SUPER_ADMIN, GlobalRole.COORDINATOR].flatMap(
      (role) => GLOBAL_ROLE_ALIASES[role] ?? [role],
    ),
  ),
];

/**
 * One call that answers "how many items wait in every review queue" for the
 * admin sidebar. Each count delegates to the service of the queue, which
 * builds its number from the SAME `where` as the list endpoint, so a badge
 * can never disagree with the tray it opens.
 *
 * `null` means the actor cannot open that queue: either the guard of the list
 * endpoint would refuse (checked here with the same permission / role
 * predicates) or the queue service answered a 403 (scope missing). Any other
 * failure is logged and also yields `null` for that key only: one broken
 * queue never takes the sidebar down. Nothing is cached: counts must drop
 * right after a decision.
 *
 * With `includeOldest`, each allowed queue with a count above zero also gives
 * the date of its oldest pending item, read from the SAME `where` as its count
 * (one aggregate per queue). It is null when the count is null or 0 or when
 * that read fails; a failure never touches another key.
 */
@Injectable()
export class ReviewQueueCountsService {
  private readonly logger = new Logger(ReviewQueueCountsService.name);

  constructor(
    private readonly authorizationContext: AuthorizationContextService,
    private readonly ecclesiasticalYear: EcclesiasticalYearService,
    private readonly actorSectionScope: ActorSectionScopeService,
    private readonly requests: RequestsService,
    private readonly membershipRequests: MembershipRequestsService,
    private readonly enrollmentReview: ClubEnrollmentReviewService,
    private readonly evidenceReview: EvidenceReviewService,
    private readonly instructorProposals: HonorInstructorProposalsService,
    private readonly investitures: InvestitureAuthorizationRequestService,
    private readonly certificateImports: AdminCertificateBulkImportsService,
    private readonly institutionalCertificates: InstitutionalCertificateRequestsService,
    private readonly certificationReview: CertificationReviewService,
    private readonly certificationCloseout: CertificationCloseoutService,
    private readonly serviceCredentials: ServiceCredentialReviewService,
    private readonly annualFolders: AnnualFoldersService,
  ) {}

  async getCounts(actorId: string): Promise<ReviewQueueCounts>;
  async getCounts(
    actorId: string,
    options: { includeOldest: true },
  ): Promise<ReviewQueueCountsWithOldest>;
  async getCounts(
    actorId: string,
    options: { includeOldest?: boolean } = {},
  ): Promise<ReviewQueueCounts | ReviewQueueCountsWithOldest> {
    const resolved =
      await this.authorizationContext.resolveUserAuthorization(actorId);
    const held = new Set(resolved.authorization.effective.permissions);
    const hasPermission = (permission: string) => held.has(permission);
    const hasRole = (roles: readonly string[]) =>
      this.holdsAnyRole(resolved, roles);
    const certificationActor = this.certificationActor(actorId, resolved);
    // Transfers and role assignments share one call; both keys await it.
    let visibleRequests: ReturnType<RequestsService['countPendingVisible']>;
    const pendingRequests = () =>
      (visibleRequests ??= this.requests.countPendingVisible(actorId));
    let oldestRequests: ReturnType<RequestsService['oldestPendingVisible']>;
    const oldestVisibleRequests = () =>
      (oldestRequests ??= this.requests.oldestPendingVisible(actorId));
    // The membership reach is resolved once for the count and its oldest.
    let reach: Promise<MembershipReach | null>;
    const membershipReach = () =>
      (reach ??= this.membershipReach(actorId, resolved));
    // Verify-only: one candidates read and one lookup feed count and oldest.
    let verifyWork: ReturnType<
      MembershipRequestsService['verifyWorkAcrossSections']
    >;
    // Approve: one aggregate feeds count and oldest.
    let approveStats: ReturnType<
      MembershipRequestsService['pendingInSectionsStats']
    >;
    const approveStatsOnce: MembershipStats = (sectionWhere) =>
      (approveStats ??=
        this.membershipRequests.pendingInSectionsStats(sectionWhere));
    const verifyOnlyWork = async () => {
      const current = await membershipReach();
      if (current?.mode !== 'verify-only') {
        throw new Error('verify-only work requested outside verify-only reach');
      }
      return (verifyWork ??= this.membershipRequests.verifyWorkAcrossSections(
        current.sectionIds,
      ));
    };

    const entries: QueueEntry[] = [
      [
        'transfers',
        hasPermission('requests:read'),
        async () => (await pendingRequests()).transfers,
        async () => (await oldestVisibleRequests()).transfers,
      ],
      [
        'role_assignments',
        hasPermission('requests:read'),
        async () => (await pendingRequests()).role_assignments,
        async () => (await oldestVisibleRequests()).role_assignments,
      ],
      [
        'membership',
        hasPermission(APPROVE_MEMBERSHIP) || hasPermission(VERIFY_CONSENT),
        async () =>
          this.countMembership(
            await membershipReach(),
            approveStatsOnce,
            verifyOnlyWork,
          ),
        async () =>
          this.oldestMembership(
            await membershipReach(),
            approveStatsOnce,
            verifyOnlyWork,
          ),
      ],
      [
        'club_enrollments',
        hasPermission('club_enrollments:validate'),
        () => this.enrollmentReview.countPending(actorId),
        () => this.enrollmentReview.oldestPending(actorId),
      ],
      // `honors` and `evidence` are the two tabs of the evidence review: the
      // same guard, the same section scope and the same `where` as
      // `GET /evidence-review/summary`. Honors are not counted in `evidence`.
      [
        'honors',
        hasPermission('validation:review') && hasRole(EVIDENCE_REVIEW_ROLES),
        () => this.evidenceReview.countPendingHonors(actorId),
        () => this.evidenceReview.oldestPendingHonors(actorId),
      ],
      [
        'evidence',
        hasPermission('validation:review') && hasRole(EVIDENCE_REVIEW_ROLES),
        () => this.evidenceReview.countPendingClasses(actorId),
        () => this.evidenceReview.oldestPendingClasses(actorId),
      ],
      [
        'instructor_proposals',
        hasRole(FIELD_REVIEW_ROLES),
        () => this.instructorProposals.countPending(actorId),
        () => this.instructorProposals.oldestPending(actorId),
      ],
      [
        'investitures',
        true,
        async () => {
          const year = await this.ecclesiasticalYear.getCurrentYear();
          return this.investitures.countPendingPeople(
            resolved.authorization,
            actorId,
            year.year_id,
          );
        },
        async () => {
          const year = await this.ecclesiasticalYear.getCurrentYear();
          return this.investitures.oldestPendingRequest(
            resolved.authorization,
            actorId,
            year.year_id,
          );
        },
      ],
      [
        'certificate_imports',
        hasRole(FIELD_REVIEW_ROLES),
        () => this.certificateImports.countPending(actorId),
        () => this.certificateImports.oldestPending(actorId),
      ],
      [
        'institutional_certificates',
        hasRole([GlobalRole.SUPER_ADMIN]),
        () => this.institutionalCertificates.countPendingReview(actorId),
        () => this.institutionalCertificates.oldestPendingReview(actorId),
      ],
      [
        'certification_requirements',
        hasPermission('certifications:review'),
        () => this.certificationReview.countTray(certificationActor),
        () => this.certificationReview.oldestTray(certificationActor),
      ],
      [
        'certification_final',
        hasPermission('certifications:review'),
        () => this.certificationCloseout.countFinalTray(certificationActor),
        () => this.certificationCloseout.oldestFinalTray(certificationActor),
      ],
      [
        'service_credentials',
        hasPermission('service_credentials:review'),
        () => this.serviceCredentials.countPending(actorId),
        () => this.serviceCredentials.oldestPending(actorId),
      ],
      [
        'evidence_folders',
        hasPermission('annual_folders:evaluate'),
        () => this.annualFolders.countEvaluationQueue(actorId),
        () => this.annualFolders.oldestEvaluationQueue(actorId),
      ],
    ];

    const settled = await Promise.all(
      entries.map(async ([key, allowed, count, oldest]) => {
        const value = allowed ? await this.safely(key, 'count', count) : null;
        if (!options.includeOldest) return { key, value, oldest: null };
        // Only a visible queue with something waiting is read for its age.
        const date =
          value !== null && value > 0
            ? await this.safely(key, 'oldest', oldest)
            : null;
        return { key, value, oldest: date ? date.toISOString() : null };
      }),
    );

    const counts = {} as ReviewQueueCounts;
    const oldest = {} as ReviewQueueOldest;
    for (const { key, value, oldest: date } of settled) {
      counts[key] = value;
      oldest[key] = date;
    }
    return options.includeOldest ? { counts, oldest } : counts;
  }

  private async countMembership(
    reach: MembershipReach | null,
    stats: MembershipStats,
    verifyWork: MembershipWork,
  ): Promise<number> {
    if (!reach) return 0;
    return reach.mode === 'approve'
      ? (await stats(reach.sectionWhere)).count
      : (await verifyWork()).count;
  }

  private async oldestMembership(
    reach: MembershipReach | null,
    stats: MembershipStats,
    verifyWork: MembershipWork,
  ): Promise<Date | null> {
    if (!reach) return null;
    return reach.mode === 'approve'
      ? (await stats(reach.sectionWhere)).oldest
      : (await verifyWork()).oldest;
  }

  /**
   * The membership badge broken down by section, for the section picker of the
   * membership screen: same reach as `countMembership`, so the `pending` of the
   * returned sections always add up to the badge. Sections with nothing pending
   * are left out; most pending first, then by id. Empty when the actor holds
   * neither membership permission (the badge is null for them).
   */
  async getMembershipSections(
    actorId: string,
  ): Promise<MembershipPendingSection[]> {
    const resolved =
      await this.authorizationContext.resolveUserAuthorization(actorId);
    const held = new Set(resolved.authorization.effective.permissions);
    if (!held.has(APPROVE_MEMBERSHIP) && !held.has(VERIFY_CONSENT)) return [];

    const reach = await this.membershipReach(actorId, resolved);
    if (!reach) return [];
    const rows =
      reach.mode === 'approve'
        ? await this.membershipRequests.countPendingBySection(
            reach.sectionWhere,
          )
        : await this.membershipRequests.countVerifyWorkBySection(
            reach.sectionIds,
          );
    const pending = rows.filter((row) => row.pending > 0);
    const names = await this.membershipRequests.sectionNames(
      pending.map((row) => row.club_section_id),
    );
    return pending
      .map((row) => ({
        club_section_id: row.club_section_id,
        club_name: names.get(row.club_section_id)?.club_name ?? null,
        club_type_name: names.get(row.club_section_id)?.club_type_name ?? null,
        pending: row.pending,
        mode: reach.mode,
      }))
      .sort(
        (a, b) =>
          b.pending - a.pending || a.club_section_id - b.club_section_id,
      );
  }

  /**
   * Which membership requests the actor reviews in the admin membership screen.
   *
   * - Approvers (`club_members:approve`): every pending, live request of the
   *   sections of their approve scope (club assignments with the permission,
   *   coordinated sections, territory). Same base `where` as
   *   `MembershipRequestsService.listPending` without `verifyOnly`.
   * - Verify-only reviewers (`consent:verify` and no approve scope anywhere:
   *   coordinators, or a club role with only that permission): the consent
   *   verify work of their sections, the same set the per-section list shows
   *   a verify-only viewer.
   *
   * An actor who approves somewhere is an approver only: their screen lists
   * every pending request of those sections, which already contains the verify
   * work there. Territory-wide `consent:verify` (no section ids) is not
   * expanded: admin roles that carry it also carry approve. null: no reach.
   */
  private async membershipReach(
    actorId: string,
    resolved: ResolvedAuthorizationProfile,
  ): Promise<MembershipReach | null> {
    const held = new Set(resolved.authorization.effective.permissions);
    if (held.has(APPROVE_MEMBERSHIP)) {
      const scope = await this.actorSectionScope.resolve(actorId, {
        club: APPROVE_MEMBERSHIP,
        global: APPROVE_MEMBERSHIP,
      });
      if (scope.all) {
        return { mode: 'approve', sectionWhere: null };
      }
      if (!isActorSectionScopeEmpty(scope)) {
        return { mode: 'approve', sectionWhere: clubSectionScopeWhere(scope) };
      }
    }

    if (
      held.has(VERIFY_CONSENT) ||
      actorHasCoordinatorPermission(resolved, VERIFY_CONSENT)
    ) {
      const scope = await this.actorSectionScope.resolve(actorId, {
        club: VERIFY_CONSENT,
        global: VERIFY_CONSENT,
      });
      if (!scope.all) {
        return { mode: 'verify-only', sectionIds: scope.sectionIds };
      }
    }
    return null;
  }

  /** Same derivation as `resolveActor` in the certification review controllers. */
  private certificationActor(
    userId: string,
    resolved: ResolvedAuthorizationProfile,
  ): { userId: string; localFieldId?: number; globalAccess: boolean } {
    const roles = new Set(
      resolved.authorization.grants.global_roles.map((grant) =>
        grant.role_name.toLowerCase(),
      ),
    );
    const localFieldId =
      resolved.authorization.effective.scope.global.local_field?.id;
    return {
      userId,
      localFieldId: typeof localFieldId === 'number' ? localFieldId : undefined,
      // Only super-admin is national; admin acts inside its anchored local field.
      globalAccess:
        roles.has(GlobalRole.SUPER_ADMIN) && typeof localFieldId !== 'number',
    };
  }

  /** Same rule as `GlobalRolesGuard`: super-admin passes, else any listed role. */
  private holdsAnyRole(
    resolved: ResolvedAuthorizationProfile,
    roles: readonly string[],
  ): boolean {
    const held = resolved.authorization.grants.global_roles.map((grant) =>
      grant.role_name.toLowerCase(),
    );
    if (held.includes(GlobalRole.SUPER_ADMIN)) {
      return true;
    }
    return roles.some((role) => held.includes(role.toLowerCase()));
  }

  private async safely<T>(
    key: ReviewQueueKey,
    what: 'count' | 'oldest',
    read: () => Promise<T>,
  ): Promise<T | null> {
    try {
      return await read();
    } catch (error: unknown) {
      if (
        error instanceof HttpException &&
        error.getStatus() === HttpStatus.FORBIDDEN
      ) {
        return null;
      }
      this.logger.error(
        `Review queue ${what} "${key}" failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
        error instanceof Error ? error.stack : undefined,
      );
      return null;
    }
  }
}
