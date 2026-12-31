import { durationStartDate } from '../classes/enrollment-duration';
import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma, investiture_status_enum } from '@prisma/client';
import { AchievementsService } from '../achievements/achievements.service';
import { CLOCK, type Clock } from '../common/clock/clock';
import { toTerritoryId } from '../common/authorization/actor-territory-scope';
import { isSuperAdminSnapshot } from '../common/authorization/role-checks';
import {
  REVIEW_REASON_MAX,
  REVIEW_REASON_MIN,
} from '../common/validation/review-reason.decorator';
import type { AuthorizationSnapshot } from '../common/services/authorization-context.service';
import {
  AppBadRequestException,
  AppConflictException,
  AppForbiddenException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { isInstitutionalInvestitureClass } from '../certificate-bulk-imports/institutional-class-codes';
import {
  ClassRequirementEligibilityService,
  type ClassRequirementEligibilityResult,
} from '../classes/class-requirement-eligibility.service';
import {
  defaultInvestitureWindow,
  investitureWindowAllowsOperation,
} from '../classes/field-investiture-window';
import { PrismaService } from '../prisma/prisma.service';
import {
  INVESTITURE_REQUEST_TIME_ZONE_FALLBACK,
  investitureRequestYearEnded,
  localCivilDay,
  normalizeInvestitureTimeZone,
} from './ecclesiastical-year-local-day';
import { InvestitureCommunicationsService } from './investiture-communications.service';
import {
  evaluatePresentation,
  GM_TYPE_NAME,
  hasCrossTypeHome,
  type PendingAuthorizationFact,
  type PresentationFacts,
  type PresentationVerdict,
} from './investiture-presentation-rules';
import {
  eligiblePastorUserIds,
  pastorCanAuthorize,
} from './investiture-pastor-eligibility';
import {
  crossTypeHomeAssignmentWhere,
  sectionMemberAssignmentWhere,
  type PresentationBlockedCode,
  type PresentationCandidate,
  type PresentationContextView,
} from './investiture-presentation-context';
import {
  displayName,
  INVESTITURE_PERSON_PENDING_TEXT,
  INVESTITURE_PERSON_REJECTED_TEXT,
} from './investiture-communications.rules';
import {
  enrollmentOnLegacyInvestiturePipeline,
  HISTORICAL_CERTIFICATE_APPLIED_REASON,
  LATER_CERTIFICATE_ACCREDITATION_REASON,
  lockInvestitureAuthorizationCalendar,
  lockInvestitureAuthorizationEnrollment,
  lockInvestitureAuthorizationPastor,
  lockInvestitureAuthorizationSection,
  lockInvestitureAuthorizationUser,
  lockInvestitureAuthorizationYear,
} from './investiture-request-lock';
import { ClubRole, GlobalRole } from '../common/authorization/roles';
export { INVESTITURE_REQUEST_USER_LOCK_PREFIX } from './investiture-request-lock';

const MARK_ROLES = new Set<string>([
  ClubRole.DIRECTOR,
  ClubRole.SECRETARY,
  ClubRole.SECRETARY_TREASURER,
]);
const FIELD_AUTHORIZER_ROLES = new Set([
  GlobalRole.DIRECTOR_LF,
  GlobalRole.ASSISTANT_LF,
]);
const COMMENT_MAX = 500;
const REASON_MAX = REVIEW_REASON_MAX;

type DecisionStore = PrismaService | Prisma.TransactionClient;

function achievementIntentKey(personId: string): string {
  return `investiture-authorization:${personId}`;
}

type ClassCompletedDelivery = {
  personId: string;
  userId: string;
  classId: number;
  className: string | null;
  clubTypeId: number | null;
  intentKey?: string;
};

export const INVESTITURE_SYSTEM_REJECTION_TEXT =
  'Al comprobar el avance, esta persona no cubría los requisitos mínimos. Revisar sus evidencias de avance.';

type PersonStatus =
  | 'PENDING'
  | 'INVESTED'
  | 'REJECTED_BY_PERSON'
  | 'REJECTED_BY_SYSTEM'
  | 'REMOVED'
  | 'CLOSED_YEAR';

export type InvestitureRequestPersonView = {
  person_id: string;
  user_id: string;
  user_name: string | null;
  class_id: number;
  class_name: string | null;
  section_name: string | null;
  enrollment_id: number;
  investiture_date: string;
  status: PersonStatus;
  can_authorize: boolean;
  authorization_comment: string | null;
  rejection_reason: string | null;
  system_reason: string | null;
  resolution_code: string | null;
  resolved_by_id: string | null;
  resolved_by_name: string | null;
  /** Who left PENDING: a person, the system, or null while PENDING or on a year close. */
  resolved_by_kind: 'person' | 'system' | null;
  /** ISO instant the person left PENDING; null while PENDING. */
  resolved_at: string | null;
  date_changed_by_id: string | null;
  date_changed_at: string | null;
};

export type InvestitureWindowState = 'open' | 'not_started' | 'closed';

/** Effective window of the section's Field for the request's year. */
export type InvestitureRequestWindowView = {
  start_date: string | null;
  end_date: string | null;
  state: InvestitureWindowState;
  /** false when the Field has no stored window and the default one applies. */
  configured: boolean;
  local_field_id: number;
};

export type InvestitureRequestAuthorizers = {
  /** The Field always authorizes in its own Field. */
  field: true;
  pastors: Array<{ user_id: string; name: string }>;
};

export type InvestitureResolutionInput = {
  invest?: Array<{ person_id: string; comment?: string | null }>;
  reject?: Array<{ person_id: string; reason?: string | null }>;
};

export type InvestitureResolutionView = {
  request_id: string;
  invested: InvestitureRequestPersonView[];
  rejected_by_person: InvestitureRequestPersonView[];
  rejected_by_system: InvestitureRequestPersonView[];
  retired: InvestitureRequestPersonView[];
  blocked: Array<{ person_id: string; code: string }>;
  already_resolved: Array<{ person_id: string; status: PersonStatus }>;
};

export type InvestitureRequestView = {
  request_id: string;
  club_section_id: number;
  ecclesiastical_year_id: number;
  /** Header data so a list can be drawn without reading every person. */
  club_id?: number | null;
  club_name?: string | null;
  section_name?: string | null;
  district_name?: string | null;
  /** People still PENDING in this request. */
  pending_count?: number;
  /** Earliest `investiture_date` among the PENDING people, or null. */
  earliest_investiture_date?: string | null;
  created_at?: string;
  /** Who presented the request; null when the id is missing. */
  created_by?: {
    user_id: string;
    name: string;
    /** Club role of that person in the section (`director`, `secretary`, `secretary-treasurer`), or null. */
    club_role: string | null;
  } | null;
  district_id?: number | null;
  local_field_id?: number | null;
  local_field_name?: string | null;
  window?: InvestitureRequestWindowView | null;
  authorizers?: InvestitureRequestAuthorizers;
  /** Latest `resolved_at` among the people of this request, or null. */
  last_resolved_at?: string | null;
  /** People of this request with status INVESTED. */
  invested_count?: number;
  /** People REJECTED_BY_PERSON or REJECTED_BY_SYSTEM. */
  rejected_count?: number;
  people: InvestitureRequestPersonView[];
};

type SectionLabel = {
  sectionName: string | null;
  clubId: number | null;
  clubName: string | null;
  districtName: string | null;
  districtId: number | null;
  localFieldId: number | null;
  localFieldName: string | null;
  timeZone: string;
};

/** Who is reading; lets `can_authorize` answer for that reader. */
type RequestViewer = { authorization: AuthorizationSnapshot; actorId: string };

type RequestExtras = {
  /** Keyed `${localFieldId}:${yearId}`. */
  windows: Map<string, InvestitureRequestWindowView>;
  pastors: Map<number, Array<{ user_id: string; name: string }>>;
  /** Keyed `${userId}:${sectionId}:${yearId}`. */
  creatorRoles: Map<string, string>;
};

type RequestLabels = {
  users: Map<string, string>;
  classes: Map<number, string>;
  sections: Map<number, SectionLabel>;
};

export type InvestitureHistoryEntry = {
  person_id: string;
  user_id: string;
  class_id: number;
  class_name?: string | null;
  club_section_id: number;
  ecclesiastical_year_id: number;
  investiture_date: string;
  status: PersonStatus | 'REJECTED';
  rejection_reason?: string | null;
  system_reason?: string | null;
  person_text: string | null;
  authorization_comment?: string | null;
  /** Resolver's name for resolved people ('Sistema' for system rejections). */
  resolved_by_name: string | null;
  /** ISO instant of the resolution (`modified_at`), resolved people only. */
  resolved_at: string | null;
};

export type InvestitureYearbookEntry = {
  enrollment_id: number;
  user_id: string;
  class_id: number;
  class_name: string | null;
  ecclesiastical_year_id: number;
};

const HISTORY_STATUSES: PersonStatus[] = [
  'INVESTED',
  'REJECTED_BY_PERSON',
  'REJECTED_BY_SYSTEM',
  'CLOSED_YEAR',
];

type WindowRange = { start_date: string; end_date: string };

type SectionContext = {
  clubSectionId: number;
  clubTypeId: number;
  mainClubId: number;
  localFieldId: number;
  timeZone: string;
  /** Set only by reads: the Field's stored zone is invalid and `timeZone` is the fallback. */
  timeZoneInvalid?: boolean;
  yearId: number;
  yearStart: string;
  yearEnd: string;
  yearActive: boolean;
  window: WindowRange | null;
  districtId: number | null;
};

const PRESENTATION_BAD_REQUEST_CODES = new Set<PresentationBlockedCode>([
  ErrorCode.INVESTITURE_REQUEST_CLASS_NOT_ELIGIBLE,
  ErrorCode.INVESTITURE_DURATION_MIN_NOT_MET,
  ErrorCode.INVESTITURE_DURATION_EXPIRED,
]);

/** Maps a blocking code back to the exception `present` has always thrown. */
function presentationException(
  code: PresentationBlockedCode,
  enrollment: { user_id: string; class_id: number },
): AppBadRequestException | AppConflictException {
  if (PRESENTATION_BAD_REQUEST_CODES.has(code)) {
    return new AppBadRequestException(code);
  }
  if (code === ErrorCode.INVESTITURE_REQUEST_ALREADY_INVESTED) {
    return new AppConflictException(code, {
      userId: enrollment.user_id,
      classId: enrollment.class_id,
    });
  }
  return new AppConflictException(code);
}

type EnrollmentRow = {
  enrollment_id: number;
  user_id: string;
  class_id: number;
  ecclesiastical_year_id: number;
  investiture_status: string;
  locked_for_validation: boolean;
  record_kind: string;
  cross_type_enrollment: boolean;
  active: boolean;
  classes: {
    name?: string | null;
    min_duration_years: number;
    max_duration_years: number;
    club_type_id: number;
    club_types: { name: string } | null;
    asset_code?: string | null;
  } | null;
  ecclesiastical_year: { start_date: Date } | null;
  duration_start_year?: { start_date: Date } | null;
};

const ENROLLMENT_ROW_SELECT = {
  enrollment_id: true,
  user_id: true,
  class_id: true,
  ecclesiastical_year_id: true,
  investiture_status: true,
  locked_for_validation: true,
  record_kind: true,
  cross_type_enrollment: true,
  active: true,
  classes: {
    select: {
      name: true,
      min_duration_years: true,
      max_duration_years: true,
      club_type_id: true,
      asset_code: true,
      club_types: { select: { name: true } },
    },
  },
  ecclesiastical_year: { select: { start_date: true } },
  duration_start_year: { select: { start_date: true } },
} satisfies Prisma.enrollmentsSelect;

const PRESENTATION_CANDIDATE_SELECT = {
  ...ENROLLMENT_ROW_SELECT,
  users: {
    select: {
      name: true,
      paternal_last_name: true,
      maternal_last_name: true,
    },
  },
} satisfies Prisma.enrollmentsSelect;

type PresentationCandidateRow = Prisma.enrollmentsGetPayload<{
  select: typeof PRESENTATION_CANDIDATE_SELECT;
}>;

@Injectable()
export class InvestitureAuthorizationRequestService {
  private readonly logger = new Logger(
    InvestitureAuthorizationRequestService.name,
  );
  private readonly clock: Clock;

  constructor(
    private readonly prisma: PrismaService,
    private readonly eligibility: ClassRequirementEligibilityService,
    private readonly achievements: AchievementsService,
    @Optional() @Inject(CLOCK) clock?: Clock,
    @Optional()
    private readonly communications?: InvestitureCommunicationsService,
  ) {
    this.clock = clock ?? { now: () => new Date() };
  }

  async present(
    authorization: AuthorizationSnapshot,
    actorId: string,
    clubSectionId: number,
    ecclesiasticalYearId: number,
    investitureDate: string,
    enrollmentIds: number[],
    now?: Date,
  ): Promise<InvestitureRequestView> {
    const enteredAt = this.decisionInstant(now);
    this.assertMarker(authorization, clubSectionId, ecclesiasticalYearId);
    this.assertSelection(enrollmentIds, investitureDate);
    const context = await this.loadContext(clubSectionId, ecclesiasticalYearId);
    this.assertYearOpen(context, enteredAt);
    this.assertTodayAllowsPresentation(context, enteredAt);
    this.assertDateInside(context, investitureDate);
    return this.append(
      actorId,
      context,
      null,
      investitureDate,
      enrollmentIds,
      now,
    );
  }

  async addPeople(
    authorization: AuthorizationSnapshot,
    actorId: string,
    requestId: string,
    investitureDate: string,
    enrollmentIds: number[],
    now?: Date,
  ): Promise<InvestitureRequestView> {
    const enteredAt = this.decisionInstant(now);
    this.assertSelection(enrollmentIds, investitureDate);
    const request = await this.requireRequest(requestId);
    this.assertMarker(
      authorization,
      request.club_section_id,
      request.ecclesiastical_year_id,
    );
    const context = await this.loadContext(
      request.club_section_id,
      request.ecclesiastical_year_id,
    );
    this.assertYearOpen(context, enteredAt);
    this.assertTodayAllowsPresentation(context, enteredAt);
    this.assertDateInside(context, investitureDate);
    return this.append(
      actorId,
      context,
      requestId,
      investitureDate,
      enrollmentIds,
      now,
    );
  }

  async remove(
    authorization: AuthorizationSnapshot,
    actorId: string,
    requestId: string,
    personId: string,
    now?: Date,
  ): Promise<InvestitureRequestPersonView> {
    const request = await this.requireRequest(requestId);
    this.assertMarker(
      authorization,
      request.club_section_id,
      request.ecclesiastical_year_id,
    );
    const context = await this.loadContext(
      request.club_section_id,
      request.ecclesiastical_year_id,
    );
    const at = this.decisionInstant(now);
    this.assertYearOpen(context, at);
    return this.prisma.$transaction(async (tx) => {
      const person = await tx.investiture_authorization_people.findUnique({
        where: { person_id: personId },
        select: { user_id: true, request_id: true },
      });
      if (!person || person.request_id !== requestId) {
        throw new AppNotFoundException(ErrorCode.INVESTITURE_REQUEST_NOT_FOUND);
      }
      await this.lockUsers(tx, [person.user_id]);
      const current = await tx.investiture_authorization_people.findUnique({
        where: { person_id: personId },
      });
      if (!current || current.status !== 'PENDING') {
        throw new AppConflictException(
          ErrorCode.INVESTITURE_REQUEST_NOT_PENDING,
        );
      }
      const updated = await tx.investiture_authorization_people.update({
        where: { person_id: personId },
        data: {
          status: 'REMOVED',
          resolved_at: at,
          resolution_code: 'REMOVED',
          resolved_by_id: actorId,
        },
      });
      return this.personView(updated);
    });
  }

  async changeDates(
    authorization: AuthorizationSnapshot,
    actorId: string,
    requestId: string,
    investitureDate: string,
    personIds: string[],
    now?: Date,
  ): Promise<InvestitureRequestView> {
    if (personIds.length === 0) {
      throw new AppBadRequestException(ErrorCode.INVESTITURE_REQUEST_EMPTY);
    }
    this.assertCivilDate(investitureDate);
    const request = await this.requireRequest(requestId);
    const marker = this.sectionRole(
      authorization,
      request.club_section_id,
      request.ecclesiastical_year_id,
    );
    if (!marker && !isSuperAdminSnapshot(authorization)) {
      throw new AppForbiddenException(ErrorCode.INVESTITURE_REQUEST_FORBIDDEN);
    }
    const context = await this.loadContext(
      request.club_section_id,
      request.ecclesiastical_year_id,
    );
    const at = this.decisionInstant(now);
    this.assertYearOpen(context, at);
    this.assertDateInside(context, investitureDate);
    const uniqueIds = [...new Set(personIds)].sort();
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.investiture_authorization_people.findMany({
        where: { person_id: { in: uniqueIds }, request_id: requestId },
      });
      if (rows.length !== uniqueIds.length) {
        throw new AppNotFoundException(ErrorCode.INVESTITURE_REQUEST_NOT_FOUND);
      }
      await this.lockUsers(
        tx,
        rows.map((row) => row.user_id),
      );
      const current = await tx.investiture_authorization_people.findMany({
        where: { person_id: { in: uniqueIds }, request_id: requestId },
      });
      if (current.some((row) => row.status !== 'PENDING')) {
        throw new AppConflictException(
          ErrorCode.INVESTITURE_REQUEST_NOT_PENDING,
        );
      }
      await tx.investiture_authorization_people.updateMany({
        where: { person_id: { in: uniqueIds }, status: 'PENDING' },
        data: {
          investiture_date: civilDateToUtc(investitureDate),
          date_changed_by_id: actorId,
          date_changed_at: at,
        },
      });
      // BCR33-N1: the section directiva keeps the board shape; super-admin
      // (no section marker) never receives another person's human reason.
      return this.readRequest(tx, requestId, marker ? 'board' : 'authorizer');
    });
  }

  async list(
    authorization: AuthorizationSnapshot,
    clubSectionId: number,
    ecclesiasticalYearId: number,
  ): Promise<InvestitureRequestView | null> {
    this.assertMarker(authorization, clubSectionId, ecclesiasticalYearId);
    const pending =
      await this.prisma.investiture_authorization_people.findFirst({
        where: {
          status: 'PENDING',
          request: {
            club_section_id: clubSectionId,
            ecclesiastical_year_id: ecclesiasticalYearId,
          },
        },
        select: { request_id: true },
      });
    if (pending) {
      return this.readRequest(this.prisma, pending.request_id);
    }
    const informed =
      await this.prisma.investiture_authorization_people.findFirst({
        where: {
          resolution_code: 'HISTORICAL_CERTIFICATE_APPLIED',
          request: {
            club_section_id: clubSectionId,
            ecclesiastical_year_id: ecclesiasticalYearId,
          },
        },
        select: { request_id: true, person_id: true },
        orderBy: [{ request_id: 'asc' }, { person_id: 'asc' }],
      });
    const laterCertificate =
      await this.prisma.investiture_authorization_people.findFirst({
        where: {
          status: 'CLOSED_YEAR',
          system_reason: LATER_CERTIFICATE_ACCREDITATION_REASON,
          request: {
            club_section_id: clubSectionId,
            ecclesiastical_year_id: ecclesiasticalYearId,
          },
        },
        select: { request_id: true, person_id: true },
        orderBy: [{ request_id: 'asc' }, { person_id: 'asc' }],
      });
    if (laterCertificate) {
      return this.readRequest(this.prisma, laterCertificate.request_id);
    }
    if (!informed) {
      return null;
    }
    return this.readRequest(this.prisma, informed.request_id);
  }

  /**
   * Read-only view for the section board: who can be presented today and why
   * the others cannot. Informative only; `present` re-checks everything under
   * its locks, so nothing here takes a lock or opens a transaction.
   */
  async presentationContext(
    authorization: AuthorizationSnapshot,
    clubSectionId: number,
    ecclesiasticalYearId: number,
    now?: Date,
  ): Promise<PresentationContextView> {
    this.assertMarker(authorization, clubSectionId, ecclesiasticalYearId);
    const at = this.decisionInstant(now);
    const context = await this.loadContext(
      clubSectionId,
      ecclesiasticalYearId,
      this.prisma,
      { validateTimeZone: false },
    );
    const { enrollments, eligibility, verdicts } =
      await this.evaluatePresentationCandidates(context);
    const pending = await this.prisma.investiture_authorization_people.findMany(
      {
        where: {
          status: 'PENDING',
          request: {
            club_section_id: clubSectionId,
            ecclesiastical_year_id: ecclesiasticalYearId,
          },
        },
        select: { person_id: true, request_id: true, enrollment_id: true },
      },
    );
    const openRequestId =
      pending.map((row) => row.request_id).sort()[0] ?? null;
    const pendingByEnrollment = new Map(
      pending.map((row) => [row.enrollment_id, row.person_id]),
    );
    const lastRejection = await this.lastRejections(
      clubSectionId,
      ecclesiasticalYearId,
    );
    const candidates: PresentationCandidate[] = enrollments.map((row) => {
      const verdict = verdicts.get(row.enrollment_id);
      const eligible = verdict?.eligible ?? false;
      const counts = eligibility.get(row.enrollment_id)?.status_counts;
      return {
        enrollment_id: row.enrollment_id,
        user_id: row.user_id,
        user_name: row.users ? displayName(row.users) : null,
        class_id: row.class_id,
        class_name: row.classes?.name ?? null,
        overall_progress:
          eligibility.get(row.enrollment_id)?.overall_progress ?? 0,
        eligible,
        blocked_code: verdict && !verdict.eligible ? verdict.code : null,
        missing_requirements_count: eligible
          ? null
          : counts
            ? counts.submitted + counts.rejected + counts.pending
            : 0,
        pending_person_id: pendingByEnrollment.get(row.enrollment_id) ?? null,
        last_rejection: lastRejection.get(row.enrollment_id) ?? null,
      };
    });
    candidates.sort(
      (left, right) =>
        Number(right.eligible) - Number(left.eligible) ||
        compareNames(left.user_name, right.user_name) ||
        left.enrollment_id - right.enrollment_id,
    );
    return {
      club_section_id: clubSectionId,
      ecclesiastical_year_id: ecclesiasticalYearId,
      window: {
        start_date: context.window?.start_date ?? null,
        end_date: context.window?.end_date ?? null,
        // `present` refuses with INVESTITURE_REQUEST_TIME_ZONE_INVALID while
        // the Field's zone is invalid, so the board must not say it is open.
        open_today:
          context.timeZoneInvalid !== true && this.windowOpenToday(context, at),
        time_zone_invalid: context.timeZoneInvalid === true,
      },
      year_open: this.isYearOpen(context, at),
      open_request_id: openRequestId,
      authorizers: await this.districtAuthorizers(context.districtId),
      candidates,
    };
  }

  /** Newest rejection per enrollment among the section's requests of the year. */
  private async lastRejections(
    clubSectionId: number,
    ecclesiasticalYearId: number,
  ): Promise<Map<number, { reason: string | null; rejected_at: string }>> {
    const rows = await this.prisma.investiture_authorization_people.findMany({
      where: {
        status: { in: ['REJECTED_BY_PERSON', 'REJECTED_BY_SYSTEM'] },
        request: {
          club_section_id: clubSectionId,
          ecclesiastical_year_id: ecclesiasticalYearId,
        },
      },
      select: {
        enrollment_id: true,
        rejection_reason: true,
        system_reason: true,
        resolved_at: true,
      },
    });
    const result = new Map<
      number,
      { reason: string | null; rejected_at: string }
    >();
    for (const row of rows) {
      if (!row.resolved_at) continue;
      const rejectedAt = row.resolved_at.toISOString();
      const current = result.get(row.enrollment_id);
      if (current && current.rejected_at >= rejectedAt) continue;
      result.set(row.enrollment_id, {
        reason: row.rejection_reason ?? row.system_reason ?? null,
        rejected_at: rejectedAt,
      });
    }
    return result;
  }

  /** Active, eligible investiture pastors of the district, sorted by name. */
  private async districtAuthorizers(
    districtId: number | null,
  ): Promise<Array<{ user_id: string; name: string }>> {
    if (districtId == null) {
      return [];
    }
    return (
      (await this.districtsAuthorizers([districtId])).get(districtId) ?? []
    );
  }

  /**
   * Same rule for several districts at once (`pastorCanAuthorize` through
   * `eligiblePastorUserIds`): three queries however many districts there are.
   */
  private async districtsAuthorizers(
    districtIds: number[],
  ): Promise<Map<number, Array<{ user_id: string; name: string }>>> {
    const result = new Map<number, Array<{ user_id: string; name: string }>>();
    if (districtIds.length === 0) {
      return result;
    }
    const rows = await this.prisma.district_investiture_pastors.findMany({
      where: { districlub_type_id: { in: districtIds }, active: true },
      select: { user_id: true, districlub_type_id: true },
    });
    if (rows.length === 0) {
      return result;
    }
    const eligible = await eligiblePastorUserIds(
      this.prisma,
      rows.map((row) => row.user_id),
    );
    const ids = [...new Set(rows.map((row) => row.user_id))].filter((id) =>
      eligible.has(id),
    );
    const names = await this.userNames(this.prisma, ids);
    for (const districtId of districtIds) {
      result.set(
        districtId,
        rows
          .filter(
            (row) =>
              row.districlub_type_id === districtId &&
              eligible.has(row.user_id),
          )
          .map((row) => ({
            user_id: row.user_id,
            name: names.get(row.user_id) ?? '',
          }))
          .sort(
            (left, right) =>
              compareNames(left.name, right.name) ||
              left.user_id.localeCompare(right.user_id),
          ),
      );
    }
    return result;
  }

  /**
   * Operational, active, not yet invested enrollments of the club type that
   * `present` would accept (members of the section for the year, plus the
   * cross-type rows of a Guía Mayor whose home is another section of the
   * club), each with the verdict `present` would give it.
   *
   * Everything is read in a constant number of queries however many people
   * there are, and decided in memory by the same rules `present` runs
   * (`evaluatePresentation`), fed by the batched facts instead of per-person
   * reads.
   */
  private async evaluatePresentationCandidates(context: SectionContext) {
    const base: Prisma.enrollmentsWhereInput = {
      active: true,
      record_kind: 'OPERATIONAL',
      investiture_status: { not: 'INVESTIDO' },
      classes: { club_type_id: context.clubTypeId },
    };
    const [members, crossType] = await Promise.all([
      this.prisma.enrollments.findMany({
        where: {
          ...base,
          users: {
            club_role_assignments: {
              some: sectionMemberAssignmentWhere(context),
            },
          },
        },
        select: PRESENTATION_CANDIDATE_SELECT,
      }),
      this.prisma.enrollments.findMany({
        where: {
          ...base,
          cross_type_enrollment: true,
          users: {
            club_role_assignments: {
              some: crossTypeHomeAssignmentWhere(context),
            },
          },
        },
        select: PRESENTATION_CANDIDATE_SELECT,
      }),
    ]);
    const memberRows = new Set(members.map((row) => row.enrollment_id));
    // IA-62: GM-02/GM-03 are institutional classes that never have requests,
    // so they are not candidates at all (`present` still refuses them).
    const loaded = [
      ...members,
      ...crossType.filter((row) => !memberRows.has(row.enrollment_id)),
    ].filter(
      (row) => !isInstitutionalInvestitureClass(row.classes?.asset_code),
    );
    const memberUsers = new Set(members.map((row) => row.user_id));
    const eligibility = new Map<number, ClassRequirementEligibilityResult>();
    const facts = await this.batchedPresentationFacts(
      context,
      loaded,
      memberUsers,
      new Set(crossType.map((row) => row.user_id)),
      eligibility,
    );
    const enrollments: typeof loaded = [];
    for (const row of loaded) {
      if (
        memberUsers.has(row.user_id) ||
        (await hasCrossTypeHome(facts, row))
      ) {
        enrollments.push(row);
      }
    }
    if (enrollments.length > 0) {
      const calculated = await this.eligibility.calculateForEnrollments(
        enrollments.map((row) => row.enrollment_id),
      );
      for (const [enrollmentId, result] of calculated) {
        eligibility.set(enrollmentId, result);
      }
    }
    const verdicts = new Map<number, PresentationVerdict>();
    for (const row of enrollments) {
      verdicts.set(
        row.enrollment_id,
        await evaluatePresentation(facts, context.clubTypeId, row),
      );
    }
    return { enrollments, eligibility, verdicts };
  }

  /**
   * Reads, once for every candidate, what `evaluatePresentation` otherwise asks
   * per person: invested rows, PENDING rows and the ecclesiastical years.
   * Membership and cross-type homes come from the candidate queries, which
   * already filter on the shared assignment predicates.
   */
  private async batchedPresentationFacts(
    context: SectionContext,
    rows: PresentationCandidateRow[],
    memberUsers: ReadonlySet<string>,
    crossTypeHomeUsers: ReadonlySet<string>,
    eligibility: ReadonlyMap<number, ClassRequirementEligibilityResult>,
  ): Promise<PresentationFacts> {
    const userIds = [...new Set(rows.map((row) => row.user_id))];
    const yearStarts = rows
      .map((row) => row.ecclesiastical_year?.start_date)
      .filter((value): value is Date => Boolean(value));
    const earliest = yearStarts.reduce<Date | null>(
      (min, value) => (min === null || value < min ? value : min),
      null,
    );
    const [invested, pending, years] =
      userIds.length === 0
        ? [[], [], []]
        : await Promise.all([
            this.prisma.enrollments.findMany({
              where: {
                user_id: { in: userIds },
                investiture_status: 'INVESTIDO',
              },
              select: {
                user_id: true,
                class_id: true,
                classes: { select: { club_types: { select: { name: true } } } },
              },
            }),
            this.prisma.investiture_authorization_people.findMany({
              where: { user_id: { in: userIds }, status: 'PENDING' },
              select: { user_id: true, class_id: true, single_slot: true },
            }),
            earliest === null
              ? Promise.resolve([] as Array<{ start_date: Date }>)
              : this.prisma.ecclesiastical_years.findMany({
                  where: {
                    start_date: {
                      gte: earliest,
                      lte: civilDateToUtc(context.yearStart),
                    },
                  },
                  select: { start_date: true },
                }),
          ]);
    const investedClasses = new Set(
      invested.map((row) => `${row.user_id}:${row.class_id}`),
    );
    const investedGuiaMayor = new Set(
      invested
        .filter((row) => row.classes?.club_types?.name === GM_TYPE_NAME)
        .map((row) => row.user_id),
    );
    const pendingByUser = new Map<string, PendingAuthorizationFact[]>();
    for (const row of pending) {
      pendingByUser.set(row.user_id, [
        ...(pendingByUser.get(row.user_id) ?? []),
        { class_id: row.class_id, single_slot: row.single_slot },
      ]);
    }
    const yearEnd = civilDateToUtc(context.yearStart).getTime();
    return {
      isSectionMember: async (userId) => memberUsers.has(userId),
      hasCrossTypeHomeAssignment: async (userId) =>
        crossTypeHomeUsers.has(userId),
      hasInvestedGuiaMayor: async (userId) => investedGuiaMayor.has(userId),
      hasInvestedClass: async (userId, classId) =>
        investedClasses.has(`${userId}:${classId}`),
      pendingAuthorizations: async (userId) => pendingByUser.get(userId) ?? [],
      elapsedYears: async (from) =>
        years.filter(
          (row) =>
            row.start_date.getTime() >= from.getTime() &&
            row.start_date.getTime() <= yearEnd,
        ).length,
      eligibility: async (enrollmentId) => eligibility.get(enrollmentId),
    };
  }

  async listForAuthorizer(
    authorization: AuthorizationSnapshot,
    actorId: string,
    ecclesiasticalYearId: number,
    options: { includeResolved?: boolean; localFieldId?: number } = {},
  ): Promise<InvestitureRequestView[]> {
    // Super-admin decides investitures with no territory limit.
    let sectionIds = isSuperAdminSnapshot(authorization)
      ? null
      : await this.authorizerSectionIds(authorization, actorId);
    if (options.localFieldId != null) {
      sectionIds = await this.fieldSectionIds(
        authorization,
        options.localFieldId,
        sectionIds,
      );
    }
    const rows = await this.prisma.investiture_authorization_requests.findMany({
      where: {
        ecclesiastical_year_id: ecclesiasticalYearId,
        ...(sectionIds ? { club_section_id: { in: [...sectionIds] } } : {}),
        OR: [
          { people: { some: { status: 'PENDING' } } },
          {
            people: {
              some: { resolution_code: 'HISTORICAL_CERTIFICATE_APPLIED' },
            },
          },
          {
            people: {
              some: {
                status: 'CLOSED_YEAR',
                system_reason: LATER_CERTIFICATE_ACCREDITATION_REASON,
              },
            },
          },
          // Same scope, every person already resolved.
          ...(options.includeResolved
            ? [
                {
                  AND: [
                    { people: { some: {} } },
                    { people: { none: { status: 'PENDING' as const } } },
                  ],
                },
              ]
            : []),
        ],
      },
      select: { request_id: true },
      orderBy: { request_id: 'asc' },
    });
    return this.readRequests(
      this.prisma,
      rows.map((row) => row.request_id),
      'authorizer',
      { authorization, actorId },
    );
  }

  /**
   * Sections of one Field for the `local_field_id` filter. Super-admin
   * (`scope` null) may filter by any Field; everyone else only by a Field
   * where they already authorize, or the filter is refused.
   */
  private async fieldSectionIds(
    authorization: AuthorizationSnapshot,
    localFieldId: number,
    scope: Set<number> | null,
  ): Promise<Set<number>> {
    const rows = await this.prisma.club_sections.findMany({
      where: { active: true, clubs: { local_field_id: localFieldId } },
      select: { club_section_id: true },
    });
    const ids = new Set(
      rows
        .map((row) => row.club_section_id)
        .filter((id) => scope === null || scope.has(id)),
    );
    const ownField = this.fieldAuthorizerFieldId(authorization);
    if (scope !== null && ids.size === 0 && ownField !== localFieldId) {
      throw new AppForbiddenException(ErrorCode.INVESTITURE_REQUEST_FORBIDDEN);
    }
    return ids;
  }

  /**
   * Number of PEOPLE awaiting a decision for one authorizer and year: the sum
   * of `pending_count` over `listForAuthorizer` (same year and section scope;
   * the extra list branches only add requests whose own PENDING people are
   * counted here too). Counts rows; no request view is loaded. Throws
   * `INVESTITURE_REQUEST_FORBIDDEN` when the actor authorizes no section.
   */
  async countPendingPeople(
    authorization: AuthorizationSnapshot,
    actorId: string,
    ecclesiasticalYearId: number,
  ): Promise<number> {
    const request = await this.pendingPeopleRequestWhere(
      authorization,
      actorId,
      ecclesiasticalYearId,
    );
    return this.prisma.investiture_authorization_people.count({
      where: { status: 'PENDING', request },
    });
  }

  /**
   * Oldest request with PENDING people, over the same year and section scope
   * as `countPendingPeople`. A person has no age of their own here: the wait
   * is the one of the request that carries them.
   */
  async oldestPendingRequest(
    authorization: AuthorizationSnapshot,
    actorId: string,
    ecclesiasticalYearId: number,
  ): Promise<Date | null> {
    const request = await this.pendingPeopleRequestWhere(
      authorization,
      actorId,
      ecclesiasticalYearId,
    );
    const { _min } =
      await this.prisma.investiture_authorization_requests.aggregate({
        where: { ...request, people: { some: { status: 'PENDING' } } },
        _min: { created_at: true },
      });
    return _min.created_at;
  }

  /** Year and section scope shared by the count and the oldest. */
  private async pendingPeopleRequestWhere(
    authorization: AuthorizationSnapshot,
    actorId: string,
    ecclesiasticalYearId: number,
  ): Promise<Prisma.investiture_authorization_requestsWhereInput> {
    const sectionIds = isSuperAdminSnapshot(authorization)
      ? null
      : await this.authorizerSectionIds(authorization, actorId);
    return {
      ecclesiastical_year_id: ecclesiasticalYearId,
      ...(sectionIds ? { club_section_id: { in: [...sectionIds] } } : {}),
    };
  }

  async readForAuthorizer(
    authorization: AuthorizationSnapshot,
    actorId: string,
    requestId: string,
  ): Promise<InvestitureRequestView> {
    const request = await this.requireRequest(requestId);
    // BCR-8: a read never depends on the stored field time zone being valid;
    // only writes (present, resolve, ...) reject an invalid zone.
    const context = await this.loadContext(
      request.club_section_id,
      request.ecclesiastical_year_id,
      this.prisma,
      { validateTimeZone: false },
    );
    await this.assertAuthorizer(authorization, actorId, context);
    // BCR-7: super-admin gets the authorizer shape (no human rejection reason).
    return this.readRequest(this.prisma, requestId, 'authorizer', {
      authorization,
      actorId,
    });
  }

  async ownHistory(actorId: string): Promise<InvestitureHistoryEntry[]> {
    const rows = await this.prisma.investiture_authorization_people.findMany({
      where: {
        user_id: actorId,
        OR: [
          { status: { in: [...HISTORY_STATUSES, 'PENDING'] } },
          {
            status: 'REMOVED',
            system_reason: HISTORICAL_CERTIFICATE_APPLIED_REASON,
          },
        ],
      },
      include: {
        request: {
          select: {
            club_section_id: true,
            ecclesiastical_year_id: true,
          },
        },
      },
      orderBy: { person_id: 'asc' },
    });
    const classNames = await this.classNames(
      this.prisma,
      rows.map((row) => row.class_id),
    );
    const resolvers = await this.userNames(
      this.prisma,
      rows.flatMap((row) => (row.resolved_by_id ? [row.resolved_by_id] : [])),
    );
    return rows.map((row) =>
      this.historyEntry(
        row,
        'person',
        classNames.get(row.class_id) ?? null,
        resolvers,
      ),
    );
  }

  async sectionHistory(
    authorization: AuthorizationSnapshot,
    clubSectionId: number,
  ): Promise<InvestitureHistoryEntry[]> {
    this.assertSectionBoard(authorization, clubSectionId);
    const rows = await this.prisma.investiture_authorization_people.findMany({
      where: {
        status: { in: HISTORY_STATUSES },
        request: { club_section_id: clubSectionId },
      },
      include: {
        request: {
          select: {
            club_section_id: true,
            ecclesiastical_year_id: true,
          },
        },
      },
      orderBy: { person_id: 'asc' },
    });
    const classNames = await this.classNames(
      this.prisma,
      rows.map((row) => row.class_id),
    );
    const resolvers = await this.userNames(
      this.prisma,
      rows.flatMap((row) => (row.resolved_by_id ? [row.resolved_by_id] : [])),
    );
    return rows.map((row) =>
      this.historyEntry(
        row,
        'section',
        classNames.get(row.class_id) ?? null,
        resolvers,
      ),
    );
  }

  async yearbook(
    authorization: AuthorizationSnapshot,
    clubSectionId: number,
  ): Promise<{
    club_section_id: number;
    entries: InvestitureYearbookEntry[];
  }> {
    this.assertSectionBoard(authorization, clubSectionId);
    const section = await this.prisma.club_sections.findUnique({
      where: { club_section_id: clubSectionId },
      select: {
        club_type_id: true,
        main_club_id: true,
      },
    });
    if (!section?.club_type_id || section.main_club_id == null) {
      throw new AppNotFoundException(
        ErrorCode.INVESTITURE_REQUEST_SECTION_NOT_FOUND,
      );
    }
    const siblings = await this.prisma.club_sections.findMany({
      where: { main_club_id: section.main_club_id },
      select: { club_section_id: true },
    });
    const assignments = await this.prisma.club_role_assignments.findMany({
      where: {
        club_section_id: {
          in: siblings.map((sibling) => sibling.club_section_id),
        },
        status: { in: ['active', 'inactive', 'ended'] },
      },
      select: { user_id: true, ecclesiastical_year_id: true },
    });
    if (assignments.length === 0) {
      return { club_section_id: clubSectionId, entries: [] };
    }
    const pairs = new Map<
      string,
      { user_id: string; ecclesiastical_year_id: number }
    >();
    for (const assignment of assignments) {
      pairs.set(
        `${assignment.user_id}:${assignment.ecclesiastical_year_id}`,
        assignment,
      );
    }
    const enrollments = await this.prisma.enrollments.findMany({
      where: {
        record_kind: 'OPERATIONAL',
        classes: { club_type_id: section.club_type_id },
        OR: [...pairs.values()].map((assignment) => ({
          user_id: assignment.user_id,
          ecclesiastical_year_id: assignment.ecclesiastical_year_id,
        })),
      },
      select: {
        enrollment_id: true,
        user_id: true,
        class_id: true,
        ecclesiastical_year_id: true,
        classes: { select: { name: true } },
      },
      orderBy: [
        { ecclesiastical_year_id: 'asc' },
        { class_id: 'asc' },
        { user_id: 'asc' },
      ],
    });
    return {
      club_section_id: clubSectionId,
      entries: enrollments.map((enrollment) => ({
        enrollment_id: enrollment.enrollment_id,
        user_id: enrollment.user_id,
        class_id: enrollment.class_id,
        class_name: enrollment.classes?.name ?? null,
        ecclesiastical_year_id: enrollment.ecclesiastical_year_id,
      })),
    };
  }

  async resolve(
    authorization: AuthorizationSnapshot,
    actorId: string,
    requestId: string,
    input: InvestitureResolutionInput,
    now?: Date,
  ): Promise<InvestitureResolutionView> {
    const invest = input.invest ?? [];
    const reject = input.reject ?? [];
    if (invest.length + reject.length === 0) {
      throw new AppBadRequestException(ErrorCode.INVESTITURE_REQUEST_EMPTY);
    }
    const ids = [
      ...invest.map((item) => item.person_id),
      ...reject.map((item) => item.person_id),
    ];
    if (new Set(ids).size !== ids.length) {
      throw new AppBadRequestException(
        ErrorCode.INVESTITURE_REQUEST_CONFLICTING_DECISION,
      );
    }
    for (const item of reject) {
      const reason = item.reason?.trim() ?? '';
      if (reason.length < REVIEW_REASON_MIN) {
        throw new AppBadRequestException(
          ErrorCode.INVESTITURE_REQUEST_REASON_REQUIRED,
        );
      }
      if (reason.length > REASON_MAX) {
        throw new AppBadRequestException(
          ErrorCode.INVESTITURE_REQUEST_TEXT_TOO_LONG,
        );
      }
    }
    for (const item of invest) {
      const comment = item.comment?.trim() ?? '';
      if (comment.length > COMMENT_MAX) {
        throw new AppBadRequestException(
          ErrorCode.INVESTITURE_REQUEST_TEXT_TOO_LONG,
        );
      }
    }
    const request = await this.requireRequest(requestId);
    const context = await this.loadContext(
      request.club_section_id,
      request.ecclesiastical_year_id,
    );
    await this.assertAuthorizer(authorization, actorId, context);
    const enteredAt = this.decisionInstant(now);
    this.assertYearOpen(context, enteredAt);
    this.assertTodayAllowsPresentation(context, enteredAt);
    const rejectIds = new Set(reject.map((item) => item.person_id));
    const outcome = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.investiture_authorization_people.findMany({
        where: { request_id: requestId, person_id: { in: ids } },
      });
      if (rows.length !== ids.length) {
        throw new AppNotFoundException(ErrorCode.INVESTITURE_REQUEST_NOT_FOUND);
      }
      await lockInvestitureAuthorizationYear(tx, context.yearId);
      await lockInvestitureAuthorizationCalendar(
        tx,
        context.localFieldId,
        context.yearId,
      );
      if (
        !isSuperAdminSnapshot(authorization) &&
        !this.fieldAuthorizesSection(authorization, context) &&
        context.districtId
      ) {
        await lockInvestitureAuthorizationPastor(
          tx,
          context.districtId,
          actorId,
        );
      }
      await this.lockSection(tx, context.clubSectionId, context.yearId);
      await this.lockUsers(
        tx,
        rows.map((row) => row.user_id),
      );
      await this.lockEnrollments(
        tx,
        rows.map((row) => row.enrollment_id),
      );
      const decision = await this.loadContext(
        request.club_section_id,
        request.ecclesiastical_year_id,
        tx,
      );
      await this.assertAuthorizer(authorization, actorId, decision, tx);
      const decidedAt = this.decisionInstant(now);
      this.assertYearOpen(decision, decidedAt);
      this.assertTodayAllowsPresentation(decision, decidedAt);
      const current = await tx.investiture_authorization_people.findMany({
        where: { request_id: requestId, person_id: { in: ids } },
      });
      const invested: InvestitureRequestPersonView[] = [];
      const rejectedByPerson: InvestitureRequestPersonView[] = [];
      const rejectedBySystem: InvestitureRequestPersonView[] = [];
      const retired: InvestitureRequestPersonView[] = [];
      const blocked: Array<{ person_id: string; code: string }> = [];
      const alreadyResolved: Array<{
        person_id: string;
        status: PersonStatus;
      }> = [];
      const emit: ClassCompletedDelivery[] = [];
      const recover: ClassCompletedDelivery[] = [];
      for (const personId of ids) {
        const person = current.find((row) => row.person_id === personId);
        if (!person) {
          throw new AppNotFoundException(
            ErrorCode.INVESTITURE_REQUEST_NOT_FOUND,
          );
        }
        if (person.status !== 'PENDING') {
          if (person.status === 'INVESTED' && person.achievement_intent_key) {
            const enrollment = await this.loadEnrollment(
              person.enrollment_id,
              tx,
            );
            recover.push({
              personId: person.person_id,
              userId: enrollment.user_id,
              classId: enrollment.class_id,
              className: enrollment.classes?.name ?? null,
              clubTypeId: enrollment.classes?.club_type_id ?? null,
            });
          }
          alreadyResolved.push({
            person_id: person.person_id,
            status: person.status,
          });
          continue;
        }
        const enrollment = await this.loadEnrollment(person.enrollment_id, tx);
        if (isInstitutionalInvestitureClass(enrollment.classes?.asset_code)) {
          const updated = await tx.investiture_authorization_people.updateMany({
            where: { person_id: person.person_id, status: 'PENDING' },
            data: {
              status: 'REMOVED',
              resolved_at: decidedAt,
              resolution_code: 'CLASS_NOT_ELIGIBLE',
            },
          });
          if (updated.count !== 1) {
            alreadyResolved.push({
              person_id: person.person_id,
              status: 'REMOVED',
            });
            continue;
          }
          retired.push(
            this.personView({
              ...person,
              status: 'REMOVED',
              resolved_at: decidedAt,
              resolution_code: 'CLASS_NOT_ELIGIBLE',
            }),
          );
          continue;
        }
        const date = civilDate(person.investiture_date);
        if (
          date < decision.yearStart ||
          date > decision.yearEnd ||
          !decision.window ||
          date < decision.window.start_date ||
          date > decision.window.end_date
        ) {
          blocked.push({
            person_id: person.person_id,
            code:
              date < decision.yearStart || date > decision.yearEnd
                ? ErrorCode.INVESTITURE_REQUEST_DATE_OUTSIDE_YEAR
                : ErrorCode.INVESTITURE_REQUEST_DATE_OUTSIDE_WINDOW,
          });
          continue;
        }
        if (!enrollment.active || enrollment.record_kind !== 'OPERATIONAL') {
          blocked.push({
            person_id: person.person_id,
            code: ErrorCode.INVESTITURE_REQUEST_NOT_OPERATIONAL,
          });
          continue;
        }
        const sameClassInvested = await this.findSameClassInvested(
          tx,
          enrollment,
        );
        if (sameClassInvested || this.legacyBlocksResolution(enrollment)) {
          const resolutionCode = sameClassInvested
            ? 'ALREADY_INVESTED'
            : 'LEGACY_PIPELINE_ACTIVE';
          const updated = await tx.investiture_authorization_people.updateMany({
            where: { person_id: person.person_id, status: 'PENDING' },
            data: {
              status: 'REMOVED',
              resolved_at: decidedAt,
              resolution_code: resolutionCode,
            },
          });
          if (updated.count !== 1) {
            alreadyResolved.push({
              person_id: person.person_id,
              status: 'REMOVED',
            });
            continue;
          }
          retired.push(
            this.personView({
              ...person,
              status: 'REMOVED',
              resolved_at: decidedAt,
              resolution_code: resolutionCode,
            }),
          );
          continue;
        }
        if (rejectIds.has(person.person_id)) {
          const reason =
            reject
              .find((item) => item.person_id === person.person_id)
              ?.reason?.trim() ?? '';
          const updated = await tx.investiture_authorization_people.updateMany({
            where: { person_id: person.person_id, status: 'PENDING' },
            data: {
              status: 'REJECTED_BY_PERSON',
              resolved_at: decidedAt,
              resolution_code: 'REJECTED_BY_PERSON',
              rejection_reason: reason,
              resolved_by_id: actorId,
            },
          });
          if (updated.count !== 1) {
            alreadyResolved.push({
              person_id: person.person_id,
              status: person.status,
            });
            continue;
          }
          rejectedByPerson.push(
            this.personView({
              ...person,
              status: 'REJECTED_BY_PERSON',
              resolved_at: decidedAt,
              rejection_reason: reason,
              resolved_by_id: actorId,
            }),
          );
          continue;
        }
        const failed = await this.failsRequirements(tx, decision, enrollment);
        if (failed) {
          const updated = await tx.investiture_authorization_people.updateMany({
            where: { person_id: person.person_id, status: 'PENDING' },
            data: {
              status: 'REJECTED_BY_SYSTEM',
              resolved_at: decidedAt,
              resolution_code: 'REQUIREMENTS',
              system_reason: INVESTITURE_SYSTEM_REJECTION_TEXT,
            },
          });
          if (updated.count !== 1) {
            alreadyResolved.push({
              person_id: person.person_id,
              status: person.status,
            });
            continue;
          }
          rejectedBySystem.push(
            this.personView({
              ...person,
              status: 'REJECTED_BY_SYSTEM',
              resolved_at: decidedAt,
              system_reason: INVESTITURE_SYSTEM_REJECTION_TEXT,
            }),
          );
          continue;
        }
        const comment =
          invest
            .find((item) => item.person_id === person.person_id)
            ?.comment?.trim() || null;
        const marked = await tx.enrollments.updateMany({
          where: {
            enrollment_id: person.enrollment_id,
            investiture_status:
              enrollment.investiture_status as investiture_status_enum,
          },
          data: {
            investiture_status: 'INVESTIDO',
            investiture_date: person.investiture_date,
            locked_for_validation: false,
          },
        });
        if (marked.count !== 1) {
          const current = await tx.enrollments.findUnique({
            where: { enrollment_id: person.enrollment_id },
            select: {
              investiture_status: true,
              locked_for_validation: true,
            },
          });
          const resolutionCode =
            current?.investiture_status === 'INVESTIDO'
              ? 'ALREADY_INVESTED'
              : current && this.legacyBlocksResolution(current)
                ? 'LEGACY_PIPELINE_ACTIVE'
                : 'CONCURRENT_STATUS';
          const retiredRow =
            await tx.investiture_authorization_people.updateMany({
              where: { person_id: person.person_id, status: 'PENDING' },
              data: {
                status: 'REMOVED',
                resolved_at: decidedAt,
                resolution_code: resolutionCode,
              },
            });
          if (retiredRow.count === 1) {
            retired.push(
              this.personView({
                ...person,
                status: 'REMOVED',
                resolved_at: decidedAt,
                resolution_code: resolutionCode,
              }),
            );
          } else {
            alreadyResolved.push({
              person_id: person.person_id,
              status: 'REMOVED',
            });
          }
          continue;
        }
        const updated = await tx.investiture_authorization_people.updateMany({
          where: { person_id: person.person_id, status: 'PENDING' },
          data: {
            status: 'INVESTED',
            resolved_at: decidedAt,
            resolution_code: 'INVESTED',
            authorization_comment: comment,
            resolved_by_id: actorId,
            achievement_intent_key: achievementIntentKey(person.person_id),
          },
        });
        if (updated.count !== 1) {
          alreadyResolved.push({
            person_id: person.person_id,
            status: person.status,
          });
          continue;
        }
        invested.push(
          this.personView({
            ...person,
            status: 'INVESTED',
            resolved_at: decidedAt,
            authorization_comment: comment,
            resolved_by_id: actorId,
          }),
        );
        emit.push({
          personId: person.person_id,
          userId: enrollment.user_id,
          classId: enrollment.class_id,
          className: enrollment.classes?.name ?? null,
          clubTypeId: enrollment.classes?.club_type_id ?? null,
        });
      }
      const wrote =
        invested.length +
        rejectedByPerson.length +
        rejectedBySystem.length +
        retired.length;
      if (wrote > 0) {
        await this.communications?.stageResults?.(tx, {
          requestId,
          actorId,
          investedIds: invested.map((person) => person.person_id),
          rejectedPersonIds: rejectedByPerson.map((person) => person.person_id),
          rejectedSystemIds: rejectedBySystem.map((person) => person.person_id),
        });
      }
      if (wrote === 0 && blocked.length > 0 && recover.length === 0) {
        throw new AppBadRequestException(blocked[0].code as ErrorCode);
      }
      if (wrote === 0 && recover.length === 0) {
        throw new AppConflictException(
          ErrorCode.INVESTITURE_REQUEST_ALREADY_RESOLVED,
        );
      }
      return {
        view: {
          request_id: requestId,
          invested,
          rejected_by_person: rejectedByPerson,
          rejected_by_system: rejectedBySystem,
          retired,
          blocked,
          already_resolved: alreadyResolved,
        },
        emit,
        recover,
        conflictOnly: wrote === 0,
      };
    });
    if (outcome.conflictOnly) {
      await this.deliverClassCompleted(outcome.recover);
      throw new AppConflictException(
        ErrorCode.INVESTITURE_REQUEST_ALREADY_RESOLVED,
      );
    }
    await this.deliverClassCompleted(outcome.emit, { swallow: true });
    await this.communications?.recordResults({
      requestId,
      actorId,
      investedIds: outcome.view.invested.map((person) => person.person_id),
      rejectedPersonIds: outcome.view.rejected_by_person.map(
        (person) => person.person_id,
      ),
      rejectedSystemIds: outcome.view.rejected_by_system.map(
        (person) => person.person_id,
      ),
    });
    // The writes build person views without names; label them the same way
    // `readRequest` does so the response matches the read.
    const labels = await this.requestLabels(this.prisma, [
      {
        club_section_id: request.club_section_id,
        people: [
          ...outcome.view.invested,
          ...outcome.view.rejected_by_person,
          ...outcome.view.rejected_by_system,
          ...outcome.view.retired,
        ],
      },
    ]);
    const sectionName =
      labels.sections.get(request.club_section_id)?.sectionName ?? null;
    const labeled = (person: InvestitureRequestPersonView) => ({
      ...person,
      user_name: labels.users.get(person.user_id) ?? null,
      class_name: labels.classes.get(person.class_id) ?? null,
      section_name: sectionName,
      rejection_reason: null,
    });
    return {
      ...outcome.view,
      invested: outcome.view.invested.map(labeled),
      rejected_by_person: outcome.view.rejected_by_person.map(labeled),
      rejected_by_system: outcome.view.rejected_by_system.map(labeled),
      retired: outcome.view.retired.map(labeled),
    };
  }

  /**
   * Entrega intenciones ya confirmadas. No comprueba año, ventana ni asignación:
   * eso solo aplica a una decisión nueva.
   */
  async reconcileConfirmedAchievementIntents(): Promise<number> {
    const people = await this.prisma.investiture_authorization_people.findMany({
      where: {
        status: 'INVESTED',
        achievement_intent_key: { not: null },
      },
    });
    const keys = people.flatMap((person) =>
      person.achievement_intent_key ? [person.achievement_intent_key] : [],
    );
    if (keys.length === 0) {
      return 0;
    }
    const finished = await this.prisma.achievement_event_log.findMany({
      where: { idempotency_key: { in: keys }, processed: true },
      select: { idempotency_key: true },
    });
    const done = new Set(
      finished.flatMap((row) =>
        row.idempotency_key ? [row.idempotency_key] : [],
      ),
    );
    let delivered = 0;
    for (const person of people) {
      const intentKey = person.achievement_intent_key;
      if (!intentKey || done.has(intentKey)) {
        continue;
      }
      try {
        const enrollment = await this.loadEnrollment(person.enrollment_id);
        await this.deliverClassCompleted([
          {
            personId: person.person_id,
            userId: enrollment.user_id,
            classId: enrollment.class_id,
            className: enrollment.classes?.name ?? null,
            clubTypeId: enrollment.classes?.club_type_id ?? null,
            intentKey,
          },
        ]);
        delivered += 1;
      } catch (error) {
        this.logger.warn(
          `No se pudo reconciliar class.completed de ${person.person_id}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    return delivered;
  }

  private decisionInstant(explicit?: Date): Date {
    return explicit ?? this.clock.now();
  }

  private async deliverClassCompleted(
    items: ClassCompletedDelivery[],
    options?: { swallow?: boolean },
  ): Promise<void> {
    for (const item of items) {
      try {
        await this.achievements.emitEvent({
          userId: item.userId,
          eventType: 'class.completed',
          payload: {
            class_id: item.classId,
            class_name: item.className,
            club_type_id: item.clubTypeId,
          },
          idempotencyKey: item.intentKey ?? achievementIntentKey(item.personId),
        });
      } catch (error) {
        if (!options?.swallow) {
          throw error;
        }
        this.logger.warn(
          `No se pudo emitir class.completed para ${item.userId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }

  private async append(
    actorId: string,
    context: SectionContext,
    requestId: string | null,
    investitureDate: string,
    enrollmentIds: number[],
    now?: Date,
  ): Promise<InvestitureRequestView> {
    const uniqueIds = [...new Set(enrollmentIds)];
    const loaded = await Promise.all(
      uniqueIds.map((enrollmentId) => this.loadEnrollment(enrollmentId)),
    );
    let operationId: string | undefined;
    try {
      operationId = await this.writePeople(
        actorId,
        context,
        requestId,
        investitureDate,
        loaded,
        now,
      );
    } catch (error) {
      const invested = investedTarget(error);
      if (invested) {
        await this.prisma.$transaction(async (tx) => {
          await this.lockUsers(tx, [invested.userId]);
          await tx.investiture_authorization_people.updateMany({
            where: {
              user_id: invested.userId,
              class_id: invested.classId,
              status: 'PENDING',
            },
            data: {
              status: 'REMOVED',
              resolved_at: this.decisionInstant(now),
              resolution_code: 'ALREADY_INVESTED',
            },
          });
        });
      }
      throw error;
    }
    const saved = await this.prisma.investiture_authorization_people.findFirst({
      where: {
        enrollment_id: { in: uniqueIds },
        status: 'PENDING',
        request: {
          club_section_id: context.clubSectionId,
          ecclesiastical_year_id: context.yearId,
        },
      },
      select: { request_id: true },
    });
    if (!saved) {
      throw new AppNotFoundException(ErrorCode.INVESTITURE_REQUEST_NOT_FOUND);
    }
    await this.communications?.recordPresentation({
      requestId: saved.request_id,
      enrollmentIds: uniqueIds,
      operationId,
    });
    return this.readRequest(this.prisma, saved.request_id);
  }

  private async writePeople(
    actorId: string,
    context: SectionContext,
    requestId: string | null,
    investitureDate: string,
    loaded: EnrollmentRow[],
    now?: Date,
  ): Promise<string> {
    const operationId = randomUUID();
    await this.prisma.$transaction(async (tx) => {
      await lockInvestitureAuthorizationYear(tx, context.yearId);
      await lockInvestitureAuthorizationCalendar(
        tx,
        context.localFieldId,
        context.yearId,
      );
      await this.lockSection(tx, context.clubSectionId, context.yearId);
      await this.lockUsers(
        tx,
        loaded.map((enrollment) => enrollment.user_id),
      );
      await this.lockEnrollments(
        tx,
        loaded.map((enrollment) => enrollment.enrollment_id),
      );
      const fresh = await this.loadContext(
        context.clubSectionId,
        context.yearId,
        tx,
      );
      const effective = this.decisionInstant(now);
      this.assertYearOpen(fresh, effective);
      this.assertTodayAllowsPresentation(fresh, effective);
      this.assertDateInside(fresh, investitureDate);
      const open = await tx.investiture_authorization_people.findFirst({
        where: {
          status: 'PENDING',
          request: {
            club_section_id: fresh.clubSectionId,
            ecclesiastical_year_id: fresh.yearId,
          },
        },
        select: { request_id: true },
      });
      let targetId = requestId;
      if (!targetId) {
        if (open) {
          targetId = open.request_id;
        } else {
          const created = await tx.investiture_authorization_requests.create({
            data: {
              club_section_id: fresh.clubSectionId,
              ecclesiastical_year_id: fresh.yearId,
              created_by_id: actorId,
            },
          });
          targetId = created.request_id;
        }
      } else if (open && open.request_id !== targetId) {
        throw new AppConflictException(ErrorCode.INVESTITURE_REQUEST_STALE);
      }
      for (const seeded of loaded) {
        const enrollment = await this.loadEnrollment(seeded.enrollment_id, tx);
        const singleSlot = await this.acceptEnrollment(tx, fresh, enrollment);
        await tx.investiture_authorization_people.create({
          data: {
            request_id: targetId,
            user_id: enrollment.user_id,
            class_id: enrollment.class_id,
            enrollment_id: enrollment.enrollment_id,
            investiture_date: civilDateToUtc(investitureDate),
            status: 'PENDING',
            single_slot: singleSlot,
          },
        });
      }
      await this.communications?.stagePresentation?.(tx, {
        requestId: targetId,
        enrollmentIds: loaded.map((enrollment) => enrollment.enrollment_id),
        operationId,
      });
    });
    return operationId;
  }

  private async acceptEnrollment(
    store: Prisma.TransactionClient,
    context: SectionContext,
    enrollment: EnrollmentRow,
  ): Promise<boolean> {
    const verdict = await this.evaluateEnrollmentForPresentation(
      store,
      context,
      enrollment,
    );
    if (!verdict.eligible) {
      throw presentationException(verdict.code, enrollment);
    }
    return verdict.singleSlot;
  }

  /**
   * Decides whether an enrollment may be presented for investiture, returning
   * the first blocking code instead of throwing. It never writes and takes no
   * lock; callers that write run it under the section/user/enrollment locks.
   * The rules live in `evaluatePresentation`; this feeds them with reads from
   * `store`, one person at a time.
   */
  private evaluateEnrollmentForPresentation(
    store: DecisionStore,
    context: SectionContext,
    enrollment: EnrollmentRow,
  ): Promise<PresentationVerdict> {
    return evaluatePresentation(
      this.databasePresentationFacts(store, context),
      context.clubTypeId,
      enrollment,
    );
  }

  private databasePresentationFacts(
    store: DecisionStore,
    context: SectionContext,
  ): PresentationFacts {
    return {
      isSectionMember: async (userId) =>
        Boolean(
          await store.club_role_assignments.findFirst({
            where: {
              user_id: userId,
              ...sectionMemberAssignmentWhere(context),
            },
            select: { assignment_id: true },
          }),
        ),
      hasCrossTypeHomeAssignment: async (userId) =>
        Boolean(
          await store.club_role_assignments.findFirst({
            where: {
              user_id: userId,
              ...crossTypeHomeAssignmentWhere(context),
            },
            select: { assignment_id: true },
          }),
        ),
      hasInvestedGuiaMayor: async (userId) =>
        Boolean(
          await store.enrollments.findFirst({
            where: {
              user_id: userId,
              investiture_status: 'INVESTIDO',
              classes: { club_types: { name: GM_TYPE_NAME } },
            },
            select: { enrollment_id: true },
          }),
        ),
      hasInvestedClass: (userId, classId) =>
        this.findSameClassInvested(store, {
          user_id: userId,
          class_id: classId,
        }),
      pendingAuthorizations: (userId) =>
        store.investiture_authorization_people.findMany({
          where: { user_id: userId, status: 'PENDING' },
          select: { class_id: true, single_slot: true },
        }),
      elapsedYears: (from) =>
        store.ecclesiastical_years.count({
          where: {
            start_date: { gte: from, lte: civilDateToUtc(context.yearStart) },
          },
        }),
      eligibility: (enrollmentId) =>
        this.eligibility.calculateForEnrollment(enrollmentId),
    };
  }

  private legacyBlocksResolution(enrollment: {
    investiture_status: string;
    locked_for_validation?: boolean | null;
  }): boolean {
    if (enrollment.investiture_status === 'FIELD_APPROVED') {
      return false;
    }
    return enrollmentOnLegacyInvestiturePipeline(enrollment);
  }

  private async findSameClassInvested(
    store: DecisionStore,
    enrollment: { user_id: string; class_id: number },
  ): Promise<boolean> {
    const invested = await store.enrollments.findFirst({
      where: {
        user_id: enrollment.user_id,
        class_id: enrollment.class_id,
        investiture_status: 'INVESTIDO',
      },
      select: { enrollment_id: true },
    });
    return Boolean(invested);
  }

  private async loadEnrollment(
    enrollmentId: number,
    store: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<EnrollmentRow> {
    const enrollment = await store.enrollments.findUnique({
      where: { enrollment_id: enrollmentId },
      select: ENROLLMENT_ROW_SELECT,
    });
    if (!enrollment) {
      throw new AppNotFoundException(
        ErrorCode.INVESTITURE_ENROLLMENT_NOT_FOUND,
      );
    }
    return enrollment;
  }

  private async loadContext(
    clubSectionId: number,
    ecclesiasticalYearId: number,
    store: DecisionStore = this.prisma,
    options: { validateTimeZone?: boolean } = {},
  ): Promise<SectionContext> {
    const section = await store.club_sections.findUnique({
      where: { club_section_id: clubSectionId },
      select: {
        club_section_id: true,
        club_type_id: true,
        active: true,
        main_club_id: true,
        clubs: {
          select: {
            local_field_id: true,
            local_fields: { select: { timezone: true } },
            churches: { select: { districlub_type_id: true } },
          },
        },
      },
    });
    if (
      !section?.active ||
      !section.clubs?.local_field_id ||
      section.main_club_id === null
    ) {
      throw new AppNotFoundException(
        ErrorCode.INVESTITURE_REQUEST_SECTION_NOT_FOUND,
      );
    }
    const year = await store.ecclesiastical_years.findUnique({
      where: { year_id: ecclesiasticalYearId },
      select: { start_date: true, end_date: true, active: true },
    });
    if (!year) {
      throw new AppNotFoundException(
        ErrorCode.INVESTITURE_REQUEST_SECTION_NOT_FOUND,
      );
    }
    const yearStart = civilDate(year.start_date);
    const yearEnd = civilDate(year.end_date);
    const stored = await store.local_field_investiture_windows.findUnique({
      where: {
        local_field_id_ecclesiastical_year_id: {
          local_field_id: section.clubs.local_field_id,
          ecclesiastical_year_id: ecclesiasticalYearId,
        },
      },
      select: { start_date: true, end_date: true },
    });
    const explicit = stored
      ? explicitWindow(
          civilDate(stored.start_date),
          civilDate(stored.end_date),
          yearStart,
          yearEnd,
        )
      : null;
    return {
      clubSectionId,
      clubTypeId: section.club_type_id,
      mainClubId: section.main_club_id,
      localFieldId: section.clubs.local_field_id,
      ...(options.validateTimeZone === false
        ? this.readTimeZone(section.clubs.local_fields?.timezone)
        : {
            timeZone: normalizeInvestitureTimeZone(
              section.clubs.local_fields?.timezone,
            ),
          }),
      yearId: ecclesiasticalYearId,
      yearStart,
      yearEnd,
      yearActive: year.active,
      window: explicit ?? defaultInvestitureWindow(yearStart, yearEnd),
      districtId: section.clubs.churches?.districlub_type_id ?? null,
    };
  }

  /**
   * Zone for read-only views: an invalid stored zone must not break the read,
   * so it falls back and is flagged for the caller to report.
   */
  private readTimeZone(value: string | null | undefined): {
    timeZone: string;
    timeZoneInvalid?: true;
  } {
    try {
      return { timeZone: normalizeInvestitureTimeZone(value) };
    } catch {
      return {
        timeZone: INVESTITURE_REQUEST_TIME_ZONE_FALLBACK,
        timeZoneInvalid: true,
      };
    }
  }

  private assertMarker(
    authorization: AuthorizationSnapshot,
    clubSectionId: number,
    ecclesiasticalYearId: number,
  ): void {
    if (!this.sectionRole(authorization, clubSectionId, ecclesiasticalYearId)) {
      throw new AppForbiddenException(ErrorCode.INVESTITURE_REQUEST_FORBIDDEN);
    }
  }

  private assertSectionBoard(
    authorization: AuthorizationSnapshot,
    clubSectionId: number,
  ): void {
    const allowed = (authorization.grants?.club_assignments ?? []).some(
      (grant) => {
        if (!grant.operational || grant.status !== 'active') {
          return false;
        }
        if (grant.section.club_section_id !== clubSectionId) {
          return false;
        }
        return MARK_ROLES.has(grant.role_name.trim().toLowerCase());
      },
    );
    if (!allowed) {
      throw new AppForbiddenException(ErrorCode.INVESTITURE_REQUEST_FORBIDDEN);
    }
  }

  private sectionRole(
    authorization: AuthorizationSnapshot,
    clubSectionId: number,
    ecclesiasticalYearId: number,
  ): string | null {
    for (const grant of authorization.grants?.club_assignments ?? []) {
      if (!grant.operational || grant.status !== 'active') {
        continue;
      }
      if (grant.section.club_section_id !== clubSectionId) {
        continue;
      }
      if (grant.ecclesiastical_year_id !== ecclesiasticalYearId) {
        continue;
      }
      const role = grant.role_name.trim().toLowerCase();
      if (MARK_ROLES.has(role)) {
        return role;
      }
    }
    return null;
  }

  private assertSelection(
    enrollmentIds: number[],
    investitureDate: string,
  ): void {
    if (enrollmentIds.length === 0) {
      throw new AppBadRequestException(ErrorCode.INVESTITURE_REQUEST_EMPTY);
    }
    this.assertCivilDate(investitureDate);
  }

  private assertCivilDate(value: string): void {
    if (!isCivilDate(value)) {
      throw new AppBadRequestException(
        ErrorCode.INVESTITURE_REQUEST_DATE_INVALID,
      );
    }
  }

  private isYearOpen(context: SectionContext, now: Date): boolean {
    const day = localDay(now, context.timeZone);
    return !(
      investitureRequestYearEnded({
        active: context.yearActive,
        endDate: context.yearEnd,
        now,
        timeZone: context.timeZone,
      }) || day < context.yearStart
    );
  }

  private assertYearOpen(context: SectionContext, now: Date): void {
    if (!this.isYearOpen(context, now)) {
      throw new AppConflictException(ErrorCode.INVESTITURE_REQUEST_YEAR_CLOSED);
    }
  }

  private windowOpenToday(context: SectionContext, now: Date): boolean {
    return investitureWindowAllowsOperation({
      now,
      timeZone: context.timeZone,
      yearStart: context.yearStart,
      yearEnd: context.yearEnd,
      yearActive: context.yearActive,
      windowStart: context.window?.start_date ?? null,
      windowEnd: context.window?.end_date ?? null,
    });
  }

  private assertTodayAllowsPresentation(
    context: SectionContext,
    now: Date,
  ): void {
    if (!this.windowOpenToday(context, now)) {
      throw new AppConflictException(
        ErrorCode.INVESTITURE_REQUEST_WINDOW_CLOSED,
      );
    }
  }

  private assertDateInside(
    context: SectionContext,
    investitureDate: string,
  ): void {
    if (
      investitureDate < context.yearStart ||
      investitureDate > context.yearEnd
    ) {
      throw new AppBadRequestException(
        ErrorCode.INVESTITURE_REQUEST_DATE_OUTSIDE_YEAR,
      );
    }
    if (
      !context.window ||
      investitureDate < context.window.start_date ||
      investitureDate > context.window.end_date
    ) {
      throw new AppBadRequestException(
        ErrorCode.INVESTITURE_REQUEST_DATE_OUTSIDE_WINDOW,
      );
    }
  }

  private async lockSection(
    store: Prisma.TransactionClient,
    clubSectionId: number,
    ecclesiasticalYearId: number,
  ): Promise<void> {
    await lockInvestitureAuthorizationSection(
      store,
      clubSectionId,
      ecclesiasticalYearId,
    );
  }

  private async lockUsers(
    store: Prisma.TransactionClient,
    userIds: string[],
  ): Promise<void> {
    for (const userId of [...new Set(userIds)].sort()) {
      await lockInvestitureAuthorizationUser(store, userId);
    }
  }

  private async lockEnrollments(
    store: Prisma.TransactionClient,
    enrollmentIds: number[],
  ): Promise<void> {
    for (const enrollmentId of [...new Set(enrollmentIds)].sort(
      (left, right) => left - right,
    )) {
      await lockInvestitureAuthorizationEnrollment(store, enrollmentId);
    }
  }

  private async requireRequest(requestId: string): Promise<{
    request_id: string;
    club_section_id: number;
    ecclesiastical_year_id: number;
  }> {
    const request =
      await this.prisma.investiture_authorization_requests.findUnique({
        where: { request_id: requestId },
        select: {
          request_id: true,
          club_section_id: true,
          ecclesiastical_year_id: true,
        },
      });
    if (!request) {
      throw new AppNotFoundException(ErrorCode.INVESTITURE_REQUEST_NOT_FOUND);
    }
    return request;
  }

  private async readRequest(
    store: Prisma.TransactionClient | PrismaService,
    requestId: string,
    audience: 'board' | 'authorizer' = 'board',
    viewer?: RequestViewer,
  ): Promise<InvestitureRequestView> {
    const request = await store.investiture_authorization_requests.findUnique({
      where: { request_id: requestId },
      select: {
        request_id: true,
        club_section_id: true,
        ecclesiastical_year_id: true,
        created_at: true,
        created_by_id: true,
        people: {
          orderBy: { person_id: 'asc' },
        },
      },
    });
    if (!request) {
      throw new AppNotFoundException(ErrorCode.INVESTITURE_REQUEST_NOT_FOUND);
    }
    const labels = await this.requestLabels(store, [request]);
    const extras = await this.requestExtras(store, [request], labels);
    return this.requestView(request, labels, audience, extras, viewer);
  }

  /** Same shape as `readRequest`, with one lookup per table for all requests. */
  private async readRequests(
    store: Prisma.TransactionClient | PrismaService,
    requestIds: string[],
    audience: 'board' | 'authorizer',
    viewer?: RequestViewer,
  ): Promise<InvestitureRequestView[]> {
    if (requestIds.length === 0) {
      return [];
    }
    const requests = await store.investiture_authorization_requests.findMany({
      where: { request_id: { in: requestIds } },
      select: {
        request_id: true,
        club_section_id: true,
        ecclesiastical_year_id: true,
        created_at: true,
        created_by_id: true,
        people: {
          orderBy: { person_id: 'asc' },
        },
      },
      orderBy: { request_id: 'asc' },
    });
    const labels = await this.requestLabels(store, requests);
    const extras = await this.requestExtras(store, requests, labels);
    return requests.map((request) =>
      this.requestView(request, labels, audience, extras, viewer),
    );
  }

  private requestView(
    request: {
      request_id: string;
      club_section_id: number;
      ecclesiastical_year_id: number;
      created_at: Date;
      created_by_id?: string | null;
      people: Parameters<
        InvestitureAuthorizationRequestService['personView']
      >[0][];
    },
    labels: RequestLabels,
    audience: 'board' | 'authorizer',
    extras?: RequestExtras,
    viewer?: RequestViewer,
  ): InvestitureRequestView {
    const section = labels.sections.get(request.club_section_id);
    const localFieldId = section?.localFieldId ?? null;
    const window =
      localFieldId != null
        ? (extras?.windows.get(
            `${localFieldId}:${request.ecclesiastical_year_id}`,
          ) ?? null)
        : null;
    const pastors =
      section?.districtId != null
        ? (extras?.pastors.get(section.districtId) ?? [])
        : [];
    // Without a viewer (the section board) the flag keeps its old meaning.
    const canDecide = viewer
      ? window?.state === 'open' &&
        this.viewerAuthorizes(viewer, localFieldId, pastors)
      : null;
    const personLabels = {
      users: labels.users,
      classes: labels.classes,
      sectionName: section?.sectionName ?? null,
    };
    const pendingDates = request.people
      .filter((person) => person.status === 'PENDING')
      .map((person) => civilDate(person.investiture_date))
      .sort();
    return {
      request_id: request.request_id,
      club_section_id: request.club_section_id,
      ecclesiastical_year_id: request.ecclesiastical_year_id,
      club_id: section?.clubId ?? null,
      club_name: section?.clubName ?? null,
      section_name: section?.sectionName ?? null,
      district_name: section?.districtName ?? null,
      pending_count: pendingDates.length,
      earliest_investiture_date: pendingDates[0] ?? null,
      created_at: request.created_at.toISOString(),
      created_by: request.created_by_id
        ? {
            user_id: request.created_by_id,
            name: labels.users.get(request.created_by_id) ?? '',
            club_role:
              extras?.creatorRoles.get(
                `${request.created_by_id}:${request.club_section_id}:${request.ecclesiastical_year_id}`,
              ) ?? null,
          }
        : null,
      district_id: section?.districtId ?? null,
      local_field_id: localFieldId,
      local_field_name: section?.localFieldName ?? null,
      window,
      authorizers: { field: true, pastors },
      last_resolved_at:
        request.people
          .flatMap((person) =>
            person.resolved_at instanceof Date ? [person.resolved_at] : [],
          )
          .sort((left, right) => right.getTime() - left.getTime())[0]
          ?.toISOString() ?? null,
      invested_count: request.people.filter(
        (person) => person.status === 'INVESTED',
      ).length,
      rejected_count: request.people.filter(
        (person) =>
          person.status === 'REJECTED_BY_PERSON' ||
          person.status === 'REJECTED_BY_SYSTEM',
      ).length,
      people: request.people.map((person) =>
        this.personView(
          person,
          audience,
          personLabels,
          canDecide === null
            ? undefined
            : person.status === 'PENDING' && canDecide,
        ),
      ),
    };
  }

  /** Same rule as `authorizerMatches`, decided from data already loaded. */
  private viewerAuthorizes(
    viewer: RequestViewer,
    localFieldId: number | null,
    pastors: Array<{ user_id: string }>,
  ): boolean {
    const { authorization, actorId } = viewer;
    if (isSuperAdminSnapshot(authorization)) {
      return true;
    }
    const fieldId = this.fieldAuthorizerFieldId(authorization);
    if (fieldId != null && fieldId === localFieldId) {
      return true;
    }
    return (
      this.hasGlobalRole(authorization, GlobalRole.PASTOR) &&
      pastors.some((pastor) => pastor.user_id === actorId)
    );
  }

  /**
   * What a list needs beyond the labels: the Field window per Field and year
   * (computed once for each pair), the pastors of each district and the club
   * role of who presented. One query per table for all requests.
   */
  private async requestExtras(
    store: Prisma.TransactionClient | PrismaService,
    requests: Array<{
      club_section_id: number;
      ecclesiastical_year_id: number;
      created_by_id?: string | null;
    }>,
    labels: RequestLabels,
  ): Promise<RequestExtras> {
    const pairs = new Map<
      string,
      { fieldId: number; yearId: number; timeZone: string }
    >();
    const districtIds = new Set<number>();
    for (const request of requests) {
      const section = labels.sections.get(request.club_section_id);
      if (section?.districtId != null) {
        districtIds.add(section.districtId);
      }
      if (section?.localFieldId != null) {
        pairs.set(`${section.localFieldId}:${request.ecclesiastical_year_id}`, {
          fieldId: section.localFieldId,
          yearId: request.ecclesiastical_year_id,
          timeZone: section.timeZone,
        });
      }
    }
    const windows = new Map<string, InvestitureRequestWindowView>();
    if (pairs.size > 0) {
      const years = await findManyIfAvailable<{
        year_id: number;
        start_date: Date;
        end_date: Date;
        active: boolean;
      }>(store, 'ecclesiastical_years', {
        where: {
          year_id: {
            in: [...new Set([...pairs.values()].map((p) => p.yearId))],
          },
        },
        select: {
          year_id: true,
          start_date: true,
          end_date: true,
          active: true,
        },
      });
      const stored = await findManyIfAvailable<{
        local_field_id: number;
        ecclesiastical_year_id: number;
        start_date: Date;
        end_date: Date;
      }>(store, 'local_field_investiture_windows', {
        where: {
          local_field_id: {
            in: [...new Set([...pairs.values()].map((p) => p.fieldId))],
          },
          ecclesiastical_year_id: {
            in: [...new Set([...pairs.values()].map((p) => p.yearId))],
          },
        },
        select: {
          local_field_id: true,
          ecclesiastical_year_id: true,
          start_date: true,
          end_date: true,
        },
      });
      const now = this.clock.now();
      for (const [key, pair] of pairs) {
        const year = years.find((row) => row.year_id === pair.yearId);
        if (!year) {
          continue;
        }
        const yearStart = civilDate(year.start_date);
        const yearEnd = civilDate(year.end_date);
        const row = stored.find(
          (item) =>
            item.local_field_id === pair.fieldId &&
            item.ecclesiastical_year_id === pair.yearId,
        );
        const explicit = row
          ? explicitWindow(
              civilDate(row.start_date),
              civilDate(row.end_date),
              yearStart,
              yearEnd,
            )
          : null;
        const effective =
          explicit ?? defaultInvestitureWindow(yearStart, yearEnd);
        const open = investitureWindowAllowsOperation({
          now,
          timeZone: pair.timeZone,
          yearStart,
          yearEnd,
          yearActive: year.active,
          windowStart: effective?.start_date ?? null,
          windowEnd: effective?.end_date ?? null,
        });
        const state: InvestitureWindowState = open
          ? 'open'
          : effective && localDay(now, pair.timeZone) < effective.start_date
            ? 'not_started'
            : 'closed';
        windows.set(key, {
          start_date: effective?.start_date ?? null,
          end_date: effective?.end_date ?? null,
          state,
          configured: explicit !== null,
          local_field_id: pair.fieldId,
        });
      }
    }
    const pastors = await this.districtsAuthorizers([...districtIds]);
    const creatorRoles = new Map<string, string>();
    const creators = requests.flatMap((request) =>
      request.created_by_id ? [request.created_by_id] : [],
    );
    if (creators.length > 0) {
      const assignments = await findManyIfAvailable<{
        user_id: string;
        club_section_id: number | null;
        ecclesiastical_year_id: number;
        roles: { role_name: string } | null;
      }>(store, 'club_role_assignments', {
        where: {
          user_id: { in: [...new Set(creators)] },
          club_section_id: {
            in: [...new Set(requests.map((r) => r.club_section_id))],
          },
          ecclesiastical_year_id: {
            in: [...new Set(requests.map((r) => r.ecclesiastical_year_id))],
          },
          active: true,
          status: 'active',
          roles: { role_name: { in: [...MARK_ROLES] } },
        },
        select: {
          user_id: true,
          club_section_id: true,
          ecclesiastical_year_id: true,
          roles: { select: { role_name: true } },
        },
      });
      // A person can hold two marker roles; the director wins.
      const rank = [
        ClubRole.DIRECTOR,
        ClubRole.SECRETARY_TREASURER,
        ClubRole.SECRETARY,
      ] as string[];
      for (const row of assignments) {
        const role = row.roles?.role_name.trim().toLowerCase();
        if (!role || row.club_section_id == null) {
          continue;
        }
        const key = `${row.user_id}:${row.club_section_id}:${row.ecclesiastical_year_id}`;
        const current = creatorRoles.get(key);
        if (!current || rank.indexOf(role) < rank.indexOf(current)) {
          creatorRoles.set(key, role);
        }
      }
    }
    return { windows, pastors, creatorRoles };
  }

  private async requestLabels(
    store: Prisma.TransactionClient | PrismaService,
    requests: Array<{
      club_section_id: number;
      created_by_id?: string | null;
      people: Array<{
        user_id: string;
        class_id: number;
        resolved_by_id?: string | null;
      }>;
    }>,
  ): Promise<RequestLabels> {
    const users = new Map<string, string>();
    const classes = new Map<number, string>();
    const people = requests.flatMap((request) => request.people);
    const userIds = [
      ...new Set([
        ...requests.flatMap((request) =>
          request.created_by_id ? [request.created_by_id] : [],
        ),
        ...people.flatMap((person) =>
          person.resolved_by_id
            ? [person.user_id, person.resolved_by_id]
            : [person.user_id],
        ),
      ]),
    ];
    const usersTable = (
      store as {
        users?: {
          findMany?: (args: unknown) => Promise<
            Array<{
              user_id: string;
              name?: string | null;
              paternal_last_name?: string | null;
              maternal_last_name?: string | null;
            }>
          >;
        };
      }
    ).users;
    if (usersTable?.findMany && userIds.length > 0) {
      const rows = await usersTable.findMany({
        where: { user_id: { in: userIds } },
        select: {
          user_id: true,
          name: true,
          paternal_last_name: true,
          maternal_last_name: true,
        },
      });
      for (const row of rows) {
        users.set(row.user_id, displayName(row));
      }
    }
    const classesTable = (
      store as {
        classes?: {
          findMany?: (
            args: unknown,
          ) => Promise<Array<{ class_id: number; name?: string | null }>>;
        };
      }
    ).classes;
    const classIds = [...new Set(people.map((person) => person.class_id))];
    if (classesTable?.findMany && classIds.length > 0) {
      const rows = await classesTable.findMany({
        where: { class_id: { in: classIds } },
        select: { class_id: true, name: true },
      });
      for (const row of rows) {
        if (row.name) {
          classes.set(row.class_id, row.name);
        }
      }
    }
    const sections = new Map<number, SectionLabel>();
    const sectionIds = [
      ...new Set(requests.map((request) => request.club_section_id)),
    ];
    const sectionRows = await store.club_sections.findMany({
      where: { club_section_id: { in: sectionIds } },
      select: {
        club_section_id: true,
        club_types: { select: { name: true } },
        clubs: {
          select: {
            club_id: true,
            name: true,
            local_field_id: true,
            local_fields: { select: { name: true, timezone: true } },
            churches: {
              select: {
                districlub_type_id: true,
                districts: { select: { name: true } },
              },
            },
          },
        },
      },
    });
    for (const row of sectionRows) {
      sections.set(row.club_section_id, {
        sectionName: row.club_types?.name ?? null,
        clubId: row.clubs?.club_id ?? null,
        clubName: row.clubs?.name ?? null,
        districtName: row.clubs?.churches?.districts?.name ?? null,
        districtId: row.clubs?.churches?.districlub_type_id ?? null,
        localFieldId: row.clubs?.local_field_id ?? null,
        localFieldName: row.clubs?.local_fields?.name ?? null,
        timeZone: this.readTimeZone(row.clubs?.local_fields?.timezone).timeZone,
      });
    }
    return { users, classes, sections };
  }

  private personView(
    person: {
      person_id: string;
      user_id: string;
      class_id: number;
      enrollment_id: number;
      investiture_date: Date;
      status: PersonStatus;
      resolution_code?: string | null;
      authorization_comment?: string | null;
      rejection_reason?: string | null;
      system_reason?: string | null;
      resolved_by_id?: string | null;
      resolved_at?: Date | null;
      date_changed_by_id?: string | null;
      date_changed_at?: Date | null;
    },
    audience: 'board' | 'authorizer' = 'board',
    labels?: {
      users: Map<string, string>;
      classes: Map<number, string>;
      sectionName: string | null;
    },
    canAuthorize?: boolean,
  ): InvestitureRequestPersonView {
    const changedAt = person.date_changed_at;
    return {
      person_id: person.person_id,
      user_id: person.user_id,
      user_name: labels?.users.get(person.user_id) ?? null,
      class_id: person.class_id,
      class_name: labels?.classes.get(person.class_id) ?? null,
      section_name: labels?.sectionName ?? null,
      enrollment_id: person.enrollment_id,
      investiture_date: civilDate(person.investiture_date),
      status: person.status,
      can_authorize: canAuthorize ?? person.status === 'PENDING',
      authorization_comment: person.authorization_comment ?? null,
      rejection_reason:
        audience === 'authorizer' ? null : (person.rejection_reason ?? null),
      system_reason: person.system_reason ?? null,
      resolution_code: person.resolution_code ?? null,
      resolved_by_id: person.resolved_by_id ?? null,
      resolved_by_name:
        person.status === 'REJECTED_BY_SYSTEM'
          ? 'Sistema'
          : (labels?.users.get(person.resolved_by_id ?? '') ?? null),
      resolved_by_kind: resolvedByKind(person),
      resolved_at:
        person.resolved_at instanceof Date
          ? person.resolved_at.toISOString()
          : null,
      date_changed_by_id: person.date_changed_by_id ?? null,
      date_changed_at:
        changedAt instanceof Date ? changedAt.toISOString() : null,
    };
  }

  private async userNames(
    store: Prisma.TransactionClient | PrismaService,
    userIds: string[],
  ): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    const unique = [...new Set(userIds)];
    const usersTable = (
      store as {
        users?: {
          findMany?: (args: unknown) => Promise<
            Array<{
              user_id: string;
              name?: string | null;
              paternal_last_name?: string | null;
              maternal_last_name?: string | null;
            }>
          >;
        };
      }
    ).users;
    if (!usersTable?.findMany || unique.length === 0) {
      return names;
    }
    const rows = await usersTable.findMany({
      where: { user_id: { in: unique } },
      select: {
        user_id: true,
        name: true,
        paternal_last_name: true,
        maternal_last_name: true,
      },
    });
    for (const row of rows) {
      names.set(row.user_id, displayName(row));
    }
    return names;
  }

  private async classNames(
    store: Prisma.TransactionClient | PrismaService,
    classIds: number[],
  ): Promise<Map<number, string>> {
    const names = new Map<number, string>();
    const classes = (
      store as {
        classes?: {
          findMany?: (
            args: unknown,
          ) => Promise<Array<{ class_id: number; name?: string | null }>>;
        };
      }
    ).classes;
    const unique = [...new Set(classIds)];
    if (!classes?.findMany || unique.length === 0) {
      return names;
    }
    const rows = await classes.findMany({
      where: { class_id: { in: unique } },
      select: { class_id: true, name: true },
    });
    for (const row of rows) {
      if (row.name) {
        names.set(row.class_id, row.name);
      }
    }
    return names;
  }

  private historyEntry(
    person: {
      person_id: string;
      user_id: string;
      class_id: number;
      investiture_date: Date;
      status: PersonStatus;
      authorization_comment?: string | null;
      rejection_reason?: string | null;
      system_reason?: string | null;
      resolved_by_id?: string | null;
      modified_at?: Date | null;
      classes?: { name?: string | null } | null;
      request: {
        club_section_id: number;
        ecclesiastical_year_id: number;
      };
    },
    audience: 'person' | 'section',
    className: string | null = person.classes?.name ?? null,
    resolverNames: ReadonlyMap<string, string> = new Map(),
  ): InvestitureHistoryEntry {
    const closedYear = person.status === 'CLOSED_YEAR';
    const laterCertificate =
      person.system_reason === LATER_CERTIFICATE_ACCREDITATION_REASON;
    const historical =
      person.system_reason === HISTORICAL_CERTIFICATE_APPLIED_REASON;
    const rejected =
      person.status === 'REJECTED_BY_PERSON' ||
      person.status === 'REJECTED_BY_SYSTEM';
    const base = {
      person_id: person.person_id,
      user_id: person.user_id,
      class_id: person.class_id,
      class_name: className ?? person.classes?.name ?? null,
      club_section_id: person.request.club_section_id,
      ecclesiastical_year_id: person.request.ecclesiastical_year_id,
      investiture_date: civilDate(person.investiture_date),
      // CLOSED_YEAR is a calendar closure, not a resolution by someone.
      resolved_by_name:
        person.status === 'REJECTED_BY_SYSTEM'
          ? 'Sistema'
          : person.status === 'INVESTED' || rejected
            ? (resolverNames.get(person.resolved_by_id ?? '') ?? null)
            : null,
      resolved_at:
        (person.status === 'INVESTED' || rejected) &&
        person.modified_at instanceof Date
          ? person.modified_at.toISOString()
          : null,
    };
    if (audience === 'person') {
      const informative = laterCertificate || historical;
      return {
        ...base,
        status: rejected ? 'REJECTED' : person.status,
        person_text:
          person.status === 'PENDING'
            ? INVESTITURE_PERSON_PENDING_TEXT
            : rejected
              ? INVESTITURE_PERSON_REJECTED_TEXT
              : informative
                ? (person.system_reason ?? null)
                : null,
        ...(person.status === 'INVESTED'
          ? { authorization_comment: person.authorization_comment ?? null }
          : {}),
      };
    }
    return {
      ...base,
      status: person.status,
      rejection_reason: closedYear ? null : (person.rejection_reason ?? null),
      system_reason:
        laterCertificate ||
        (!closedYear && person.status === 'REJECTED_BY_SYSTEM')
          ? (person.system_reason ?? null)
          : closedYear
            ? null
            : (person.system_reason ?? null),
      person_text: null,
    };
  }

  private async failsRequirements(
    store: Prisma.TransactionClient,
    context: SectionContext,
    enrollment: EnrollmentRow,
  ): Promise<boolean> {
    if (enrollment.investiture_status === 'EXPIRED') {
      return true;
    }
    const result = await this.eligibility.calculateForEnrollment(
      enrollment.enrollment_id,
    );
    if (!result?.investiture_eligibility.eligible) {
      return true;
    }
    if (!enrollment.classes || !enrollment.ecclesiastical_year) {
      return true;
    }
    const elapsed = await store.ecclesiastical_years.count({
      where: {
        start_date: {
          gte: durationStartDate({
            ecclesiastical_year: enrollment.ecclesiastical_year,
            duration_start_year: enrollment.duration_start_year,
          }),
          lte: civilDateToUtc(context.yearStart),
        },
      },
    });
    return (
      elapsed < enrollment.classes.min_duration_years ||
      elapsed > enrollment.classes.max_duration_years
    );
  }

  private async assertAuthorizer(
    authorization: AuthorizationSnapshot,
    actorId: string,
    context: SectionContext,
    store: DecisionStore = this.prisma,
  ): Promise<void> {
    const allowed = await this.authorizerMatches(
      authorization,
      actorId,
      context,
      store,
    );
    if (!allowed) {
      throw new AppForbiddenException(ErrorCode.INVESTITURE_REQUEST_FORBIDDEN);
    }
  }

  private fieldAuthorizesSection(
    authorization: AuthorizationSnapshot,
    context: SectionContext,
  ): boolean {
    const fieldId = this.fieldAuthorizerFieldId(authorization);
    return fieldId != null && fieldId === context.localFieldId;
  }

  private async authorizerMatches(
    authorization: AuthorizationSnapshot,
    actorId: string,
    context: SectionContext,
    store: DecisionStore = this.prisma,
  ): Promise<boolean> {
    // Super-admin authorizes any section (invest, reject, read, list).
    if (isSuperAdminSnapshot(authorization)) {
      return true;
    }
    if (this.fieldAuthorizesSection(authorization, context)) {
      return true;
    }
    if (
      !this.hasGlobalRole(authorization, GlobalRole.PASTOR) ||
      !context.districtId
    ) {
      return false;
    }
    const assignment = await store.district_investiture_pastors.findFirst({
      where: {
        user_id: actorId,
        districlub_type_id: context.districtId,
        active: true,
      },
      select: { user_id: true },
    });
    if (assignment == null) {
      return false;
    }
    // BCR-6: el rol del token puede estar vencido; la cuenta y el rol vigentes
    // se comprueban con la misma regla del listado y de los correos.
    return pastorCanAuthorize(store, actorId);
  }

  private async authorizerSectionIds(
    authorization: AuthorizationSnapshot,
    actorId: string,
  ): Promise<Set<number>> {
    const fieldId = this.fieldAuthorizerFieldId(authorization);
    const districtIds = await this.pastorDistrictIds(authorization, actorId);
    if (fieldId == null && districtIds.length === 0) {
      throw new AppForbiddenException(ErrorCode.INVESTITURE_REQUEST_FORBIDDEN);
    }
    const ids = new Set<number>();
    if (fieldId != null) {
      const rows = await this.prisma.club_sections.findMany({
        where: { active: true, clubs: { local_field_id: fieldId } },
        select: { club_section_id: true },
      });
      for (const row of rows) {
        ids.add(row.club_section_id);
      }
    }
    if (districtIds.length > 0) {
      const rows = await this.prisma.club_sections.findMany({
        where: {
          active: true,
          clubs: {
            churches: { districlub_type_id: { in: districtIds } },
          },
        },
        select: { club_section_id: true },
      });
      for (const row of rows) {
        ids.add(row.club_section_id);
      }
    }
    return ids;
  }

  private async pastorDistrictIds(
    authorization: AuthorizationSnapshot,
    actorId: string,
  ): Promise<number[]> {
    if (!this.hasGlobalRole(authorization, GlobalRole.PASTOR)) {
      return [];
    }
    const rows = await this.prisma.district_investiture_pastors.findMany({
      where: { user_id: actorId, active: true },
      select: { districlub_type_id: true },
    });
    if (
      rows.length === 0 ||
      !(await pastorCanAuthorize(this.prisma, actorId))
    ) {
      return [];
    }
    return rows.map((row) => row.districlub_type_id);
  }

  private fieldAuthorizerFieldId(
    authorization: AuthorizationSnapshot,
  ): number | null {
    const roles = new Set(
      (authorization.grants?.global_roles ?? []).map((grant) =>
        grant.role_name.trim().toLowerCase(),
      ),
    );
    const matches = [...FIELD_AUTHORIZER_ROLES].some((role) => roles.has(role));
    if (!matches) {
      return null;
    }
    return (
      toTerritoryId(authorization.effective?.scope?.global?.local_field?.id) ??
      null
    );
  }

  private hasGlobalRole(
    authorization: AuthorizationSnapshot,
    roleName: string,
  ): boolean {
    return (authorization.grants?.global_roles ?? []).some(
      (grant) => grant.role_name.trim().toLowerCase() === roleName,
    );
  }
}

/** Rows of a table when the store has it; stores without it read as empty. */
async function findManyIfAvailable<T>(
  store: unknown,
  table: string,
  args: unknown,
): Promise<T[]> {
  const delegate = (
    store as Record<
      string,
      { findMany?: (args: unknown) => Promise<T[]> } | undefined
    >
  )[table];
  return delegate?.findMany ? delegate.findMany(args) : [];
}

/**
 * Who took the person out of PENDING. A year close is the calendar, not a
 * decision, so it has no resolver; a removal with no actor was the system.
 */
function resolvedByKind(person: {
  status: PersonStatus;
  resolved_by_id?: string | null;
}): 'person' | 'system' | null {
  if (person.status === 'PENDING' || person.status === 'CLOSED_YEAR') {
    return null;
  }
  if (person.status === 'REJECTED_BY_SYSTEM') {
    return 'system';
  }
  return person.resolved_by_id ? 'person' : 'system';
}

function compareNames(left: string | null, right: string | null): number {
  if (left === right) {
    return 0;
  }
  if (left === null) {
    return 1;
  }
  if (right === null) {
    return -1;
  }
  return left.localeCompare(right, 'es');
}

function explicitWindow(
  startDate: string,
  endDate: string,
  yearStart: string,
  yearEnd: string,
): WindowRange | null {
  if (!isCivilDate(startDate) || !isCivilDate(endDate)) {
    return null;
  }
  if (startDate > endDate) {
    return null;
  }
  if (startDate < yearStart || endDate > yearEnd) {
    return null;
  }
  return { start_date: startDate, end_date: endDate };
}

function isCivilDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  return civilDate(civilDateToUtc(value)) === value;
}

function civilDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function civilDateToUtc(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

function localDay(now: Date, timeZone: string): string {
  return localCivilDay(now, timeZone);
}

function investedTarget(
  error: unknown,
): { userId: string; classId: number } | null {
  if (!(error instanceof AppConflictException)) {
    return null;
  }
  if (error.code !== ErrorCode.INVESTITURE_REQUEST_ALREADY_INVESTED) {
    return null;
  }
  const namedArgs = error.getResponse().namedArgs;
  const userId = namedArgs?.userId;
  const classId = namedArgs?.classId;
  if (typeof userId !== 'string' || typeof classId !== 'number') {
    return null;
  }
  return { userId, classId };
}
