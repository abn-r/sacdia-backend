import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  AppBadRequestException,
  AppConflictException,
  AppForbiddenException,
  AppInternalServerErrorException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { Prisma, role_category } from '@prisma/client';
import { createHash } from 'node:crypto';
import {
  AuthorizationContextService,
  type AuthorizationSnapshot,
  type ResolvedAuthorizationProfile,
} from '../common/services/authorization-context.service';
import {
  FILE_STORAGE_SERVICE,
  StorageBucketAlias,
} from '../common/services/file-storage.service';
import type { FileStorageService } from '../common/services/file-storage.service';
import { PrismaService } from '../prisma/prisma.service';
import { ageAt } from '../common/age/age.util';
import { roleHolderAssignmentWhere } from '../rbac/role-holder-assignment';
import { CamporeeStaffService } from '../camporee-staff/camporee-staff.service';
import {
  AddCamporeeJudgeDto,
  AssignCamporeeEventJudgeDto,
  CamporeeEventJudgeAssignmentResponseDto,
  CamporeeEventRubricResponseDto,
  CamporeeEventSectionResultResponseDto,
  CamporeeEventScoreReceiptResponseDto,
  CamporeeJudgeCandidateResponseDto,
  CamporeeJudgeEligibilityReason,
  CamporeeJudgeResponseDto,
  CamporeeLeaderboardResponseDto,
  CamporeeOfficialScoreResponseDto,
  CamporeeScoreBreakdownResponseDto,
  CamporeeScoreSource,
  CamporeeScopeType,
  ReplaceCamporeeEventRubricsDto,
  SubmitCamporeeEventScoreDto,
  UpdateCamporeeJudgeDto,
  UpdateCamporeeEventJudgeAssignmentDto,
} from './dto';
import { GlobalRole } from '../common/authorization/roles';
import {
  ADMIN_SCOPE_ROLES,
  FIELD_ADMIN_ROLES,
} from '../common/authorization/role-sets';
import {
  type ActorTerritoryScope,
  clubsWhereForActor,
  hasTerritorialRecorte,
  resolveActorTerritoryScope,
} from '../common/authorization/actor-territory-scope';
import { pendingScoringOpening } from './scoring-opening';

type CamporeeScope = { type: CamporeeScopeType; camporeeId: number };
type PrismaLike = Record<string, any>;

const CAMPOREE_JUDGE_CANDIDATE_LIMIT = 200;
const MASTER_GUIDES_CLUB_TYPE_ID = 3;

const camporeeJudgeCandidateUserSelect = Prisma.validator<Prisma.usersSelect>()(
  {
    user_id: true,
    email: true,
    name: true,
    paternal_last_name: true,
    maternal_last_name: true,
    user_image: true,
    active: true,
    access_app: true,
    access_panel: true,
    birthday: true,
    union_id: true,
    local_field_id: true,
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
      where: {
        active: true,
        roles: {
          active: true,
          role_category: role_category.CLUB,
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
    enrollments: {
      where: {
        active: true,
        investiture_status: 'INVESTIDO',
      },
      select: {
        investiture_status: true,
        classes: {
          select: {
            name: true,
            club_type_id: true,
            club_types: {
              select: {
                name: true,
              },
            },
          },
        },
      },
    },
  },
);

type CamporeeJudgeCandidateUserRecord = Prisma.usersGetPayload<{
  select: typeof camporeeJudgeCandidateUserSelect;
}>;

type CamporeeEventRecord = {
  camporee_event_id: number;
  local_camporee_id: number | null;
  union_camporee_id: number | null;
  max_points: number;
  min_points?: number | null;
  scoring_enabled?: boolean;
  active?: boolean;
  day_number?: number;
  starts_at?: string | null;
  status?: string;
  local_camporee?: {
    local_field_id: number;
    ecclesiastical_year?: number;
    start_date?: Date;
    timezone?: string;
  } | null;
  union_camporee?: {
    union_id: number;
    ecclesiastical_year?: number;
    start_date?: Date;
    timezone?: string;
  } | null;
};

type RubricRecord = {
  camporee_event_rubric_id: number;
  camporee_event_id: number;
  title: string;
  description: string | null;
  max_points: unknown;
  display_order: number;
  active: boolean;
};

type EnrollmentRecord = {
  camporee_club_id: number;
  club_section_id: number | null;
  club_id?: number | null;
  status?: string | null;
};

type JudgeAssignmentRecord = {
  camporee_event_judge_assignment_id: string;
  camporee_event_id: number;
  camporee_judge_id: string;
  camporee_club_id: number | null;
  club_section_id: number;
  judge_role: 'primary' | 'assistant';
  active: boolean;
  camporee_judge?: {
    user_id: string;
    active: boolean;
    status: string;
  } | null;
};

type CamporeeJudgeRecord = {
  camporee_judge_id: string;
  local_camporee_id: number | null;
  union_camporee_id: number | null;
  user_id: string;
  status: string;
  notes: string | null;
  active: boolean;
  user: {
    email: string | null;
    name: string | null;
    paternal_last_name?: string | null;
    maternal_last_name?: string | null;
    user_image: string | null;
  };
};

const OFFICIAL_RESULT_INCLUDE = {
  source_submission: {
    include: {
      submitter: {
        select: {
          name: true,
          paternal_last_name: true,
          maternal_last_name: true,
        },
      },
      items: {
        include: {
          rubric: {
            select: { title: true, max_points: true, display_order: true },
          },
        },
      },
    },
  },
} as const;

type TerritoryCut = Extract<
  ActorTerritoryScope,
  { level: 'division' | 'union' | 'local_field' }
>;

/** Territory that owns a camporee: its local field (local only), union and division. */
type CamporeeOwner = {
  localFieldId?: number;
  unionId?: number;
  divisionId?: number;
};

/**
 * Who reads camporee scores and how much of them:
 * - `full`: every section. Super-admin, and admin or field/union/division
 *   roles whose territory owns the camporee.
 * - `district`: a pastor; clubs of their assigned districts + own sections.
 * - `own`: their own sections only, without position. Club roles and
 *   members; also an admin-scope or field role whose territory does not own
 *   the camporee (a local field in its union's camporee), which adds the
 *   sections of its territory (`territory`).
 */
type ScoreViewer =
  | { kind: 'full' }
  | { kind: 'district'; districtIds: Set<number>; ownSectionIds: Set<number> }
  | { kind: 'own'; ownSectionIds: Set<number>; territory?: TerritoryCut };

/** Global roles that see the full camporee leaderboard (with positions). */
const LEADERBOARD_FULL_VIEW_ROLES = [
  ...ADMIN_SCOPE_ROLES,
  ...FIELD_ADMIN_ROLES,
] as const;

@Injectable()
export class CamporeeScoringService {
  private readonly logger = new Logger(CamporeeScoringService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly authorizationContext: AuthorizationContextService,
    private readonly camporeeStaffService: CamporeeStaffService,
    @Inject(FILE_STORAGE_SERVICE)
    private readonly fileStorage: FileStorageService,
  ) {}

  private db(tx?: PrismaLike): PrismaLike {
    return tx ?? this.prisma;
  }

  private toNumber(value: unknown): number {
    if (value == null) return 0;
    if (typeof value === 'number') return value;
    if (typeof value === 'bigint') return Number(value);
    if (typeof value === 'string') return Number(value);
    if (typeof (value as { toNumber?: () => number }).toNumber === 'function') {
      return (value as { toNumber: () => number }).toNumber();
    }
    return Number(value);
  }

  private round2(value: number): number {
    return Number(value.toFixed(2));
  }

  private normalizeText(value: string | null | undefined): string {
    return (value ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toLowerCase();
  }

  private getAdultCutoffDate(referenceDate = new Date()): Date {
    const cutoff = new Date(referenceDate);
    cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 18);
    return cutoff;
  }

  private extractRoleNames(
    rows: Array<{ roles: { role_name: string } }>,
  ): string[] {
    return rows.map((row) => row.roles.role_name);
  }

  private buildJudgeEligibility(
    user: CamporeeJudgeCandidateUserRecord,
  ): CamporeeJudgeEligibilityReason[] {
    const roles = [
      ...this.extractRoleNames(user.users_roles),
      ...this.extractRoleNames(user.club_role_assignments),
    ].map((role) => this.normalizeText(role));
    const reasons: CamporeeJudgeEligibilityReason[] = [];

    if (user.birthday && ageAt(user.birthday, new Date()) >= 18) {
      reasons.push('adult');
    }

    if (roles.includes(GlobalRole.PASTOR)) {
      reasons.push('pastor_role');
    }

    const hasInvestedMasterGuide = user.enrollments.some((enrollment) => {
      const className = this.normalizeText(enrollment.classes.name);
      const clubTypeName = this.normalizeText(
        enrollment.classes.club_types.name,
      );

      return (
        enrollment.investiture_status === 'INVESTIDO' &&
        (enrollment.classes.club_type_id === MASTER_GUIDES_CLUB_TYPE_ID ||
          clubTypeName === 'guias mayores' ||
          className.includes('guia mayor'))
      );
    });

    if (hasInvestedMasterGuide) {
      reasons.push('invested_master_guide');
    }

    return reasons;
  }

  private async resolvePrivateProfileUrl(
    value: string | null | undefined,
  ): Promise<string | null> {
    if (!value) return null;

    try {
      return await this.fileStorage.getSignedDownloadUrl(
        StorageBucketAlias.USER_PROFILES,
        value,
        { expiresInSeconds: 300 },
      );
    } catch (error) {
      this.logger.warn(
        'Failed to generate signed URL for camporee judge candidate profile. Returning original value.',
        error,
      );
      return value;
    }
  }

  private async toJudgeCandidate(
    user: CamporeeJudgeCandidateUserRecord,
  ): Promise<CamporeeJudgeCandidateResponseDto> {
    const roles = [
      ...new Set([
        ...this.extractRoleNames(user.users_roles),
        ...this.extractRoleNames(user.club_role_assignments),
      ]),
    ].sort((a, b) => a.localeCompare(b));
    const eligibilityReasons = this.buildJudgeEligibility(user);

    return {
      user_id: user.user_id,
      email: user.email ?? null,
      name: user.name,
      paternal_last_name: user.paternal_last_name,
      maternal_last_name: user.maternal_last_name,
      full_name: [user.name, user.paternal_last_name, user.maternal_last_name]
        .filter(Boolean)
        .join(' ')
        .trim(),
      user_image: await this.resolvePrivateProfileUrl(user.user_image),
      active: user.active,
      access_app: user.access_app ?? false,
      access_panel: user.access_panel ?? false,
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
      camporee_judge_eligible: eligibilityReasons.length > 0,
      camporee_judge_eligibility_reasons: eligibilityReasons,
    };
  }

  private mapRubric(row: RubricRecord): CamporeeEventRubricResponseDto {
    return {
      camporee_event_rubric_id: row.camporee_event_rubric_id,
      camporee_event_id: row.camporee_event_id,
      title: row.title,
      description: row.description ?? null,
      max_points: this.toNumber(row.max_points),
      display_order: row.display_order,
      active: row.active,
    };
  }

  private mapAssignment(
    row: JudgeAssignmentRecord,
  ): CamporeeEventJudgeAssignmentResponseDto {
    return {
      camporee_event_judge_assignment_id:
        row.camporee_event_judge_assignment_id,
      camporee_event_id: row.camporee_event_id,
      camporee_judge_id: row.camporee_judge_id,
      camporee_club_id: row.camporee_club_id ?? null,
      club_section_id: row.club_section_id,
      judge_role: row.judge_role,
      active: row.active,
    };
  }

  private joinFullName(
    user:
      | {
          name?: string | null;
          paternal_last_name?: string | null;
          maternal_last_name?: string | null;
        }
      | null
      | undefined,
  ): string | null {
    return (
      [user?.name, user?.paternal_last_name, user?.maternal_last_name]
        .filter(Boolean)
        .join(' ') || null
    );
  }

  private async mapJudge(
    row: CamporeeJudgeRecord,
  ): Promise<CamporeeJudgeResponseDto> {
    return {
      camporee_judge_id: row.camporee_judge_id,
      user_id: row.user_id,
      name: row.user?.name ?? null,
      full_name: this.joinFullName(row.user),
      email: row.user?.email ?? null,
      notes: row.notes ?? null,
      user_image: await this.resolvePrivateProfileUrl(row.user?.user_image),
      status: row.status,
      active: row.active,
    };
  }

  private mapResult(row: any): CamporeeEventSectionResultResponseDto {
    return {
      camporee_event_section_result_id: row.camporee_event_section_result_id,
      camporee_event_id: row.camporee_event_id,
      camporee_club_id: row.camporee_club_id ?? null,
      club_section_id: row.club_section_id,
      source_submission_id: row.source_submission_id,
      score_status: row.score_status ?? 'scored',
      is_no_show: row.is_no_show ?? false,
      total_awarded_points: this.toNumber(row.total_awarded_points),
      total_max_points: this.toNumber(row.total_max_points),
      percentage: this.toNumber(row.percentage),
      active: row.active,
    };
  }

  private mapScoreReceipt(
    submission: any,
    result: any,
  ): CamporeeEventScoreReceiptResponseDto {
    if (!result) {
      throw new AppInternalServerErrorException(
        ErrorCode.CAMPOREE_SCORING_RECEIPT_INCOMPLETE,
      );
    }
    return {
      ...this.mapResult(result),
      active: true,
      camporee_event_score_submission_id:
        submission.camporee_event_score_submission_id,
      raw_awarded_points: this.toNumber(submission.raw_awarded_points),
      minimum_adjustment_points: this.toNumber(
        submission.minimum_adjustment_points,
      ),
      submitted_by: submission.submitted_by,
      submitted_at: submission.created_at,
      finalized_by: result.finalized_by,
      finalized_at: result.finalized_at,
      notes: submission.notes ?? null,
      items: (submission.items ?? []).map((item: any) => ({
        camporee_event_rubric_id: item.camporee_event_rubric_id,
        awarded_points: this.toNumber(item.awarded_points),
        notes: item.notes ?? null,
      })),
    };
  }

  private async findScoreSubmissionByIdempotencyKey(
    db: PrismaLike,
    actorUserId: string,
    idempotencyKey: string,
  ): Promise<any | null> {
    return db.camporee_event_score_submissions.findFirst({
      where: {
        submitted_by: actorUserId,
        idempotency_key: idempotencyKey,
      },
      include: {
        items: {
          orderBy: { camporee_event_rubric_id: 'asc' },
        },
        section_results: {
          orderBy: { created_at: 'asc' },
          take: 1,
        },
      },
    });
  }

  private mapIdempotentScoreReceipt(
    submission: any,
    requestHash: string,
  ): CamporeeEventScoreReceiptResponseDto {
    if (submission.request_hash !== requestHash) {
      throw new AppConflictException(ErrorCode.IDEMPOTENCY_KEY_REUSED);
    }
    return this.mapScoreReceipt(submission, submission.section_results?.[0]);
  }

  private isPrismaUniqueConstraintError(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: unknown }).code === 'P2002'
    );
  }

  private createScoreRequestHash(
    eventId: number,
    clubSectionId: number,
    dto: SubmitCamporeeEventScoreDto,
    source: CamporeeScoreSource,
    scoreStatus: 'scored' | 'no_show',
  ): string {
    const canonicalPayload = {
      target: { event_id: eventId, club_section_id: clubSectionId },
      source,
      score_status: scoreStatus,
      no_show: dto.no_show === true,
      notes: dto.notes?.normalize('NFC').trim() ?? null,
      expected_active_result_id:
        dto.expected_active_result_id?.toLowerCase() ?? null,
      items: (dto.items ?? [])
        .map((item) => ({
          camporee_event_rubric_id: item.camporee_event_rubric_id,
          awarded_points: this.round2(item.awarded_points),
          notes: item.notes?.normalize('NFC').trim() ?? null,
        }))
        .sort(
          (left, right) =>
            left.camporee_event_rubric_id - right.camporee_event_rubric_id,
        ),
    };

    return createHash('sha256')
      .update(JSON.stringify(canonicalPayload))
      .digest('hex');
  }

  private getEventScope(event: CamporeeEventRecord): CamporeeScope {
    if (event.local_camporee_id) {
      return { type: 'local', camporeeId: event.local_camporee_id };
    }
    if (event.union_camporee_id) {
      return { type: 'union', camporeeId: event.union_camporee_id };
    }
    throw new AppBadRequestException(
      ErrorCode.CAMPOREE_EVENT_CAMPOREE_NOT_FOUND,
    );
  }

  private async resolveEvent(
    eventId: number,
    tx?: PrismaLike,
  ): Promise<CamporeeEventRecord> {
    const event = await this.db(tx).camporee_events.findUnique({
      where: { camporee_event_id: eventId },
      include: {
        local_camporee: {
          select: {
            local_field_id: true,
            ecclesiastical_year: true,
            start_date: true,
            timezone: true,
          },
        },
        union_camporee: {
          select: {
            union_id: true,
            ecclesiastical_year: true,
            start_date: true,
            timezone: true,
          },
        },
      },
    });

    if (!event) {
      throw new AppNotFoundException(ErrorCode.CAMPOREE_EVENT_NOT_FOUND, {
        id: eventId,
      });
    }

    return event;
  }

  private async ensureCamporeeExists(scope: CamporeeScope): Promise<void> {
    const exists =
      scope.type === 'local'
        ? await this.db().local_camporees.findUnique({
            where: { local_camporee_id: scope.camporeeId },
            select: { local_camporee_id: true },
          })
        : await this.db().union_camporees.findUnique({
            where: { union_camporee_id: scope.camporeeId },
            select: { union_camporee_id: true },
          });

    if (!exists) {
      throw new AppNotFoundException(
        ErrorCode.CAMPOREE_EVENT_CAMPOREE_NOT_FOUND,
        {
          id: scope.camporeeId,
        },
      );
    }
  }

  private async resolveCamporeeUserScopeWhere(
    scope: CamporeeScope,
  ): Promise<Prisma.usersWhereInput> {
    if (scope.type === 'local') {
      const camporee = await this.db().local_camporees.findUnique({
        where: { local_camporee_id: scope.camporeeId },
        select: { local_field_id: true },
      });

      if (!camporee) {
        throw new AppNotFoundException(
          ErrorCode.CAMPOREE_EVENT_CAMPOREE_NOT_FOUND,
          { id: scope.camporeeId },
        );
      }

      return { local_field_id: camporee.local_field_id };
    }

    const camporee = await this.db().union_camporees.findUnique({
      where: { union_camporee_id: scope.camporeeId },
      select: { union_id: true },
    });

    if (!camporee) {
      throw new AppNotFoundException(
        ErrorCode.CAMPOREE_EVENT_CAMPOREE_NOT_FOUND,
        {
          id: scope.camporeeId,
        },
      );
    }

    return { union_id: camporee.union_id };
  }

  private async ensureSectionEnrollment(
    event: CamporeeEventRecord,
    clubSectionId: number,
    tx?: PrismaLike,
  ): Promise<EnrollmentRecord> {
    const where = event.local_camporee_id
      ? { camporee_id: event.local_camporee_id }
      : { union_camporee_id: event.union_camporee_id };

    const enrollment = await this.db(tx).camporee_clubs.findFirst({
      where: {
        ...where,
        club_section_id: clubSectionId,
        active: true,
        status: { in: ['registered', 'approved'] },
      },
      select: {
        camporee_club_id: true,
        club_section_id: true,
        club_id: true,
        status: true,
      },
    });

    if (!enrollment) {
      throw new AppBadRequestException(
        ErrorCode.CAMPOREE_SCORING_SECTION_NOT_ENROLLED,
        { clubSectionId },
      );
    }

    return enrollment;
  }

  private async ensureClubRegistrationClosedForEvent(
    event: CamporeeEventRecord,
    tx?: PrismaLike,
  ): Promise<void> {
    const closedAt = event.local_camporee_id
      ? (
          await this.db(tx).local_camporees.findUnique({
            where: { local_camporee_id: event.local_camporee_id },
            select: { club_registration_closed_at: true },
          })
        )?.club_registration_closed_at
      : (
          await this.db(tx).union_camporees.findUnique({
            where: { union_camporee_id: event.union_camporee_id },
            select: { club_registration_closed_at: true },
          })
        )?.club_registration_closed_at;

    if (!closedAt) {
      throw new AppBadRequestException(
        ErrorCode.CAMPOREE_CLUB_REGISTRATION_NOT_CLOSED,
      );
    }
  }

  private async getActiveRubrics(
    eventId: number,
    tx?: PrismaLike,
  ): Promise<RubricRecord[]> {
    return this.db(tx).camporee_event_rubrics.findMany({
      where: { camporee_event_id: eventId, active: true },
      orderBy: [{ display_order: 'asc' }, { camporee_event_rubric_id: 'asc' }],
    });
  }

  private validateRubricTotal(
    event: CamporeeEventRecord,
    items: { max_points: number }[],
  ): void {
    const sum = this.round2(
      items.reduce((total, item) => total + Number(item.max_points), 0),
    );
    const maxPoints = this.round2(Number(event.max_points));
    if (sum !== maxPoints) {
      throw new AppBadRequestException(
        ErrorCode.CAMPOREE_SCORING_RUBRIC_SUM_MISMATCH,
        { sum, maxPoints },
      );
    }
  }

  private async findPrimaryAssignment(
    eventId: number,
    clubSectionId: number,
    actorUserId: string,
    tx?: PrismaLike,
  ): Promise<JudgeAssignmentRecord | null> {
    return this.db(tx).camporee_event_judge_assignments.findFirst({
      where: {
        camporee_event_id: eventId,
        club_section_id: clubSectionId,
        judge_role: 'primary',
        active: true,
        camporee_judge: {
          user_id: actorUserId,
          active: true,
          status: 'active',
        },
      },
      include: { camporee_judge: true },
    });
  }

  /**
   * Sections (among `clubSectionIds`, or any) each user currently belongs to,
   * with a role or as a plain member.
   */
  private async findOwnSectionIds(
    userIds: string[],
    clubSectionIds?: number[],
  ): Promise<Map<string, number[]>> {
    const own = new Map<string, number[]>();
    if (userIds.length === 0) return own;
    const rows = await this.db().club_role_assignments.findMany({
      where: {
        user_id: { in: userIds },
        club_section_id: clubSectionIds
          ? { in: clubSectionIds }
          : { not: null },
        ...roleHolderAssignmentWhere(),
        status: 'active',
      },
      select: { user_id: true, club_section_id: true },
    });
    for (const row of rows as Array<{
      user_id: string;
      club_section_id: number;
    }>) {
      const sections = own.get(row.user_id) ?? [];
      if (!sections.includes(row.club_section_id)) {
        sections.push(row.club_section_id);
      }
      own.set(row.user_id, sections);
    }
    return own;
  }

  /**
   * The primary judge writes the official score, so nobody may be the primary
   * judge of a section they belong to. An assistant writes no score and may.
   */
  private async ensureNotOwnSection(
    userId: string,
    clubSectionId: number,
  ): Promise<void> {
    const own = await this.findOwnSectionIds([userId], [clubSectionId]);
    if (own.has(userId)) {
      throw new AppConflictException(
        ErrorCode.CAMPOREE_SCORING_JUDGE_OWN_SECTION,
      );
    }
  }

  private async findAnyAssignmentForActor(
    eventId: number,
    clubSectionId: number,
    actorUserId: string,
    tx?: PrismaLike,
  ): Promise<JudgeAssignmentRecord | null> {
    return this.db(tx).camporee_event_judge_assignments.findFirst({
      where: {
        camporee_event_id: eventId,
        club_section_id: clubSectionId,
        active: true,
        camporee_judge: {
          user_id: actorUserId,
          active: true,
          status: 'active',
        },
      },
      include: { camporee_judge: true },
    });
  }

  private roleNames(resolved: ResolvedAuthorizationProfile): Set<string> {
    return new Set(
      resolved.authorization.grants.global_roles.map((grant) =>
        grant.role_name.toLowerCase(),
      ),
    );
  }

  private hasPermission(
    resolved: ResolvedAuthorizationProfile,
    permission: string,
  ): boolean {
    return resolved.authorization.effective.permissions.includes(permission);
  }

  private canAccessEventScope(
    resolved: ResolvedAuthorizationProfile,
    event: CamporeeEventRecord,
  ): boolean {
    if (event.local_camporee_id) {
      return this.authorizationContext.canAccessHierarchyScope(
        resolved,
        {
          local_field_id: event.local_camporee?.local_field_id ?? null,
        },
        'current-write',
      );
    }

    return this.authorizationContext.canAccessHierarchyScope(
      resolved,
      {
        union_id: event.union_camporee?.union_id ?? null,
      },
      'current-write',
    );
  }

  private async canManageScoring(
    event: CamporeeEventRecord,
    actorUserId: string,
  ): Promise<boolean> {
    const resolved =
      await this.authorizationContext.resolveUserAuthorization(actorUserId);
    return (
      this.hasPermission(resolved, 'camporee_events:update') &&
      this.canAccessEventScope(resolved, event)
    );
  }

  private async assertCanManageCamporeeJudge(
    judge: Pick<CamporeeJudgeRecord, 'local_camporee_id' | 'union_camporee_id'>,
    actorUserId: string,
  ): Promise<void> {
    const resolved =
      await this.authorizationContext.resolveUserAuthorization(actorUserId);
    if (!this.hasPermission(resolved, 'camporee_events:update')) {
      throw new AppForbiddenException(ErrorCode.CAMPOREE_EVENT_ACCESS_DENIED);
    }

    let canAccess = false;
    if (judge.local_camporee_id) {
      const camporee = await this.db().local_camporees.findUnique({
        where: { local_camporee_id: judge.local_camporee_id },
        select: { local_field_id: true },
      });
      if (!camporee) {
        throw new AppNotFoundException(
          ErrorCode.CAMPOREE_EVENT_CAMPOREE_NOT_FOUND,
          { id: judge.local_camporee_id },
        );
      }
      canAccess = this.authorizationContext.canAccessHierarchyScope(
        resolved,
        { local_field_id: camporee.local_field_id },
        'current-write',
      );
    } else if (judge.union_camporee_id) {
      const camporee = await this.db().union_camporees.findUnique({
        where: { union_camporee_id: judge.union_camporee_id },
        select: { union_id: true },
      });
      if (!camporee) {
        throw new AppNotFoundException(
          ErrorCode.CAMPOREE_EVENT_CAMPOREE_NOT_FOUND,
          { id: judge.union_camporee_id },
        );
      }
      canAccess = this.authorizationContext.canAccessHierarchyScope(
        resolved,
        { union_id: camporee.union_id },
        'current-write',
      );
    }

    if (!canAccess) {
      throw new AppForbiddenException(ErrorCode.CAMPOREE_EVENT_ACCESS_DENIED);
    }
  }

  private async canReadScoring(
    event: CamporeeEventRecord,
    actorUserId: string,
  ): Promise<boolean> {
    const resolved =
      await this.authorizationContext.resolveUserAuthorization(actorUserId);
    return (
      (this.hasPermission(resolved, 'camporee_events:read') ||
        this.hasPermission(resolved, 'camporee_events:update')) &&
      this.canAccessEventScope(resolved, event)
    );
  }

  private async resolveManualScoreSource(
    event: CamporeeEventRecord,
    actorUserId: string,
  ): Promise<'manual_lf' | 'admin_override' | null> {
    const resolved =
      await this.authorizationContext.resolveUserAuthorization(actorUserId);
    const roles = this.roleNames(resolved);
    const hasTerritorialManagerRole =
      roles.has(GlobalRole.ASSISTANT_LF) ||
      roles.has(GlobalRole.DIRECTOR_LF) ||
      roles.has(GlobalRole.ASSISTANT_UNION) ||
      roles.has(GlobalRole.DIRECTOR_UNION);
    const hasGlobalAdminRole =
      roles.has(GlobalRole.ADMIN) ||
      roles.has(GlobalRole.ASSISTANT_ADMIN) ||
      roles.has(GlobalRole.SUPER_ADMIN);

    if (
      (!hasTerritorialManagerRole && !hasGlobalAdminRole) ||
      !this.canAccessEventScope(resolved, event)
    ) {
      return null;
    }

    return hasGlobalAdminRole ? 'admin_override' : 'manual_lf';
  }

  async getEventRubrics(
    eventId: number,
    actorUserId: string,
  ): Promise<{
    rubrics: CamporeeEventRubricResponseDto[];
    min_points: number;
    scoring_opens_at: Date | null;
  }> {
    const event = await this.resolveEvent(eventId);
    const canRead = await this.canReadScoring(event, actorUserId);
    const assignedJudge =
      await this.db().camporee_event_judge_assignments.findFirst({
        where: {
          camporee_event_id: eventId,
          active: true,
          camporee_judge: {
            user_id: actorUserId,
            active: true,
            status: 'active',
          },
        },
        select: { camporee_event_judge_assignment_id: true },
      });

    if (!canRead && !assignedJudge) {
      throw new AppForbiddenException(ErrorCode.CAMPOREE_SCORING_FORBIDDEN);
    }

    const rubrics = await this.getActiveRubrics(eventId);
    return {
      rubrics: rubrics.map((rubric) => this.mapRubric(rubric)),
      min_points: this.round2(this.toNumber(event.min_points ?? 0)),
      scoring_opens_at: pendingScoringOpening(event, new Date()),
    };
  }

  async getOfficialScore(
    eventId: number,
    clubSectionId: number,
    actorUserId: string,
  ): Promise<CamporeeOfficialScoreResponseDto | null> {
    const event = await this.resolveEvent(eventId);
    const canRead = await this.canReadScoring(event, actorUserId);
    const assignedJudge =
      await this.db().camporee_event_judge_assignments.findFirst({
        where: {
          camporee_event_id: eventId,
          active: true,
          camporee_judge: {
            user_id: actorUserId,
            active: true,
            status: 'active',
          },
        },
        select: { camporee_event_judge_assignment_id: true },
      });

    if (!canRead && !assignedJudge) {
      throw new AppForbiddenException(ErrorCode.CAMPOREE_SCORING_FORBIDDEN);
    }

    // A judge reads the sections it scores. Anyone else follows the
    // leaderboard rules: admins everything, a pastor their districts, a club
    // role only its own sections.
    if (!assignedJudge) {
      const resolved =
        await this.authorizationContext.resolveUserAuthorization(actorUserId);
      const viewer = await this.resolveScoreViewer(
        resolved.authorization,
        actorUserId,
        this.getEventScope(event),
      );
      if (viewer.kind !== 'full') {
        const section = await this.db().club_sections.findUnique({
          where: { club_section_id: clubSectionId },
          select: { clubs: { select: { districlub_type_id: true } } },
        });
        const districtId = section?.clubs?.districlub_type_id ?? null;
        const territorySectionIds = await this.territorySectionIds(viewer, [
          clubSectionId,
        ]);
        if (
          !this.viewerSeesSection(
            viewer,
            clubSectionId,
            districtId,
            territorySectionIds,
          )
        ) {
          throw new AppForbiddenException(ErrorCode.CAMPOREE_SCORING_FORBIDDEN);
        }
      }
    }

    const result = await this.db().camporee_event_section_results.findFirst({
      where: {
        camporee_event_id: eventId,
        club_section_id: clubSectionId,
        active: true,
      },
      include: OFFICIAL_RESULT_INCLUDE,
    });

    if (!result) return null;
    return this.mapOfficialScore(result);
  }

  private mapOfficialScore(result: any): CamporeeOfficialScoreResponseDto {
    const submission = result.source_submission;
    const submitter = submission?.submitter;
    const items = [...(submission?.items ?? [])].sort(
      (left: any, right: any) =>
        (left.rubric?.display_order ?? 0) - (right.rubric?.display_order ?? 0),
    );

    return {
      camporee_event_section_result_id: result.camporee_event_section_result_id,
      score_status: result.score_status === 'no_show' ? 'no_show' : 'scored',
      is_no_show: result.is_no_show ?? false,
      total_awarded_points: this.round2(
        this.toNumber(result.total_awarded_points),
      ),
      total_max_points: this.round2(this.toNumber(result.total_max_points)),
      raw_awarded_points: this.round2(
        this.toNumber(submission?.raw_awarded_points ?? 0),
      ),
      minimum_adjustment_points: this.round2(
        this.toNumber(submission?.minimum_adjustment_points ?? 0),
      ),
      notes: submission?.notes ?? null,
      submitted_at: submission?.created_at ?? result.finalized_at,
      evaluator_name: [
        submitter?.name,
        submitter?.paternal_last_name,
        submitter?.maternal_last_name,
      ]
        .filter(Boolean)
        .join(' ')
        .trim(),
      items: items.map((item: any) => ({
        camporee_event_rubric_id: item.camporee_event_rubric_id,
        title: item.rubric?.title ?? '',
        awarded_points: this.round2(this.toNumber(item.awarded_points)),
        max_points: this.round2(this.toNumber(item.rubric?.max_points ?? 0)),
        notes: item.notes ?? null,
      })),
    };
  }

  async replaceEventRubrics(
    eventId: number,
    dto: ReplaceCamporeeEventRubricsDto,
    actorUserId: string,
  ): Promise<CamporeeEventRubricResponseDto[]> {
    const event = await this.resolveEvent(eventId);

    // Disabling scoring with no rubric items sets nothing up and is what the
    // admin sends right after creating/editing a non-scored event. Only
    // enabling scoring or setting rubric items must wait for club
    // registration to close.
    const onlyDisablesScoring = !dto.scoring_enabled && dto.items.length === 0;
    if (!onlyDisablesScoring) {
      await this.ensureClubRegistrationClosedForEvent(event);
    }

    if (dto.scoring_enabled && dto.items.length === 0) {
      throw new AppBadRequestException(
        ErrorCode.CAMPOREE_SCORING_RUBRICS_REQUIRED,
      );
    }

    if (dto.scoring_enabled) {
      this.validateRubricTotal(event, dto.items);
    }

    const created = await this.prisma.$transaction(async (tx) => {
      const db = this.db(tx);
      await db.camporee_events.update({
        where: { camporee_event_id: eventId },
        data: {
          scoring_enabled: dto.scoring_enabled,
          modified_by: actorUserId,
        },
      });

      await db.camporee_event_rubrics.updateMany({
        where: { camporee_event_id: eventId, active: true },
        data: {
          active: false,
          modified_by: actorUserId,
          modified_at: new Date(),
        },
      });

      if (!dto.scoring_enabled) return [];

      const rows: RubricRecord[] = [];
      for (const [index, item] of dto.items.entries()) {
        rows.push(
          await db.camporee_event_rubrics.create({
            data: {
              camporee_event_id: eventId,
              title: item.title,
              description: item.description ?? null,
              max_points: item.max_points,
              display_order: item.display_order ?? index,
              created_by: actorUserId,
              modified_by: actorUserId,
            },
          }),
        );
      }
      return rows;
    });

    return created.map((rubric) => this.mapRubric(rubric));
  }

  async listCamporeeJudges(
    scope: CamporeeScope,
  ): Promise<CamporeeJudgeResponseDto[]> {
    await this.ensureCamporeeExists(scope);
    const rows = await this.db().camporee_judges.findMany({
      where:
        scope.type === 'local'
          ? { local_camporee_id: scope.camporeeId, active: true }
          : { union_camporee_id: scope.camporeeId, active: true },
      include: {
        user: {
          select: {
            email: true,
            name: true,
            paternal_last_name: true,
            maternal_last_name: true,
            user_image: true,
          },
        },
      },
      orderBy: { created_at: 'asc' },
    });

    const ownSections = await this.findOwnSectionIds(
      rows.map((row: CamporeeJudgeRecord) => row.user_id),
    );
    return Promise.all(
      rows.map(async (row: CamporeeJudgeRecord) => ({
        ...(await this.mapJudge(row)),
        own_section_ids: ownSections.get(row.user_id) ?? [],
      })),
    );
  }

  async listCamporeeJudgeCandidates(
    scope: CamporeeScope,
  ): Promise<CamporeeJudgeCandidateResponseDto[]> {
    const camporeeUserWhere = await this.resolveCamporeeUserScopeWhere(scope);
    const adultCutoff = this.getAdultCutoffDate();

    const users = await this.db().users.findMany({
      where: {
        active: true,
        ...camporeeUserWhere,
        OR: [
          { birthday: { lte: adultCutoff } },
          {
            users_roles: {
              some: {
                active: true,
                roles: {
                  active: true,
                  role_category: role_category.GLOBAL,
                  role_name: { equals: GlobalRole.PASTOR, mode: 'insensitive' },
                },
              },
            },
          },
          {
            enrollments: {
              some: {
                active: true,
                investiture_status: 'INVESTIDO',
              },
            },
          },
        ],
      },
      select: camporeeJudgeCandidateUserSelect,
      orderBy: [
        { name: 'asc' },
        { paternal_last_name: 'asc' },
        { email: 'asc' },
      ],
      take: CAMPOREE_JUDGE_CANDIDATE_LIMIT,
    });

    const candidates = await Promise.all(
      users.map((user: CamporeeJudgeCandidateUserRecord) =>
        this.toJudgeCandidate(user),
      ),
    );

    return candidates.filter((candidate) => candidate.camporee_judge_eligible);
  }

  async addJudgeToCamporee(
    scope: CamporeeScope,
    dto: AddCamporeeJudgeDto,
    actorUserId: string,
  ): Promise<CamporeeJudgeResponseDto> {
    const camporeeUserWhere = await this.resolveCamporeeUserScopeWhere(scope);

    const user = await this.db().users.findFirst({
      where: {
        user_id: dto.user_id,
        active: true,
        ...camporeeUserWhere,
      },
      select: camporeeJudgeCandidateUserSelect,
    });
    if (!user) {
      throw new AppNotFoundException(ErrorCode.CAMPOREE_USER_NOT_FOUND);
    }

    const eligibilityReasons = this.buildJudgeEligibility(user);
    if (eligibilityReasons.length === 0) {
      throw new AppBadRequestException(ErrorCode.CAMPOREE_JUDGE_NOT_ELIGIBLE);
    }

    const where =
      scope.type === 'local'
        ? {
            local_camporee_id: scope.camporeeId,
            user_id: dto.user_id,
            active: true,
          }
        : {
            union_camporee_id: scope.camporeeId,
            user_id: dto.user_id,
            active: true,
          };

    const existing = await this.db().camporee_judges.findFirst({ where });
    if (existing) {
      await this.camporeeStaffService.ensureJudgeStaffMember(
        scope,
        dto.user_id,
        actorUserId,
      );
      return {
        camporee_judge_id: existing.camporee_judge_id,
        user_id: existing.user_id,
        name: user.name ?? null,
        full_name: this.joinFullName(user),
        email: user.email ?? null,
        notes: existing.notes ?? null,
        user_image: await this.resolvePrivateProfileUrl(user.user_image),
        status: existing.status,
        active: existing.active,
      };
    }

    const created = await this.db().camporee_judges.create({
      data: {
        ...(scope.type === 'local'
          ? { local_camporee_id: scope.camporeeId }
          : { union_camporee_id: scope.camporeeId }),
        user_id: dto.user_id,
        notes: dto.notes ?? null,
        created_by: actorUserId,
        modified_by: actorUserId,
      },
    });

    await this.camporeeStaffService.ensureJudgeStaffMember(
      scope,
      dto.user_id,
      actorUserId,
    );

    return {
      camporee_judge_id: created.camporee_judge_id,
      user_id: created.user_id,
      name: user.name ?? null,
      full_name: this.joinFullName(user),
      email: user.email ?? null,
      notes: created.notes ?? null,
      user_image: await this.resolvePrivateProfileUrl(user.user_image),
      status: created.status,
      active: created.active,
    };
  }

  async updateCamporeeJudge(
    judgeId: string,
    dto: UpdateCamporeeJudgeDto,
    actorUserId: string,
  ): Promise<CamporeeJudgeResponseDto> {
    const judge = await this.db().camporee_judges.findUnique({
      where: { camporee_judge_id: judgeId },
      include: {
        user: {
          select: {
            email: true,
            name: true,
            paternal_last_name: true,
            maternal_last_name: true,
            user_image: true,
          },
        },
      },
    });
    if (!judge) {
      throw new AppNotFoundException(
        ErrorCode.CAMPOREE_SCORING_JUDGE_NOT_FOUND,
        { id: judgeId },
      );
    }

    await this.assertCanManageCamporeeJudge(judge, actorUserId);

    const nextActive = dto.active ?? judge.active;
    const nextStatus = dto.status ?? judge.status;
    const shouldDeactivateAssignments =
      nextActive === false || nextStatus !== 'active';
    const now = new Date();

    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await this.db(tx).camporee_judges.update({
        where: { camporee_judge_id: judgeId },
        data: {
          ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
          ...(dto.status !== undefined ? { status: dto.status } : {}),
          ...(dto.active !== undefined ? { active: dto.active } : {}),
          modified_by: actorUserId,
          modified_at: now,
        },
        include: {
          user: {
            select: {
              email: true,
              name: true,
              paternal_last_name: true,
              maternal_last_name: true,
              user_image: true,
            },
          },
        },
      });

      if (shouldDeactivateAssignments) {
        await this.db(tx).camporee_event_judge_assignments.updateMany({
          where: { camporee_judge_id: judgeId, active: true },
          data: {
            active: false,
            modified_by: actorUserId,
            modified_at: now,
          },
        });
      }

      return row;
    });

    return this.mapJudge(updated);
  }

  async deactivateCamporeeJudge(
    judgeId: string,
    actorUserId: string,
  ): Promise<CamporeeJudgeResponseDto> {
    return this.updateCamporeeJudge(
      judgeId,
      { status: 'inactive', active: false },
      actorUserId,
    );
  }

  async listEventJudgeAssignments(
    eventId: number,
  ): Promise<CamporeeEventJudgeAssignmentResponseDto[]> {
    await this.resolveEvent(eventId);
    const rows = await this.db().camporee_event_judge_assignments.findMany({
      where: { camporee_event_id: eventId, active: true },
      orderBy: [{ club_section_id: 'asc' }, { judge_role: 'desc' }],
    });
    return rows.map((row: JudgeAssignmentRecord) => this.mapAssignment(row));
  }

  async assignJudgeToSection(
    eventId: number,
    dto: AssignCamporeeEventJudgeDto,
    actorUserId: string,
  ): Promise<CamporeeEventJudgeAssignmentResponseDto> {
    const event = await this.resolveEvent(eventId);
    await this.ensureClubRegistrationClosedForEvent(event);
    const enrollment = await this.ensureSectionEnrollment(
      event,
      dto.club_section_id,
    );

    const judge = await this.db().camporee_judges.findUnique({
      where: { camporee_judge_id: dto.camporee_judge_id },
    });
    if (!judge || !judge.active || judge.status !== 'active') {
      throw new AppNotFoundException(
        ErrorCode.CAMPOREE_SCORING_JUDGE_NOT_FOUND,
      );
    }

    const sameScope = event.local_camporee_id
      ? judge.local_camporee_id === event.local_camporee_id
      : judge.union_camporee_id === event.union_camporee_id;
    if (!sameScope) {
      throw new AppBadRequestException(ErrorCode.CAMPOREE_EVENT_ACCESS_DENIED);
    }

    if (dto.judge_role === 'primary') {
      await this.ensureNotOwnSection(judge.user_id, dto.club_section_id);
    }

    await this.camporeeStaffService.ensureJudgeStaffMember(
      this.getEventScope(event),
      judge.user_id,
      actorUserId,
    );

    if (dto.judge_role === 'primary') {
      const existingPrimary =
        await this.db().camporee_event_judge_assignments.findFirst({
          where: {
            camporee_event_id: eventId,
            club_section_id: dto.club_section_id,
            judge_role: 'primary',
            active: true,
          },
        });
      if (existingPrimary) {
        throw new AppConflictException(
          ErrorCode.CAMPOREE_SCORING_PRIMARY_JUDGE_CONFLICT,
        );
      }
    }

    const created = await this.db().camporee_event_judge_assignments.create({
      data: {
        camporee_event_id: eventId,
        camporee_judge_id: dto.camporee_judge_id,
        camporee_club_id: dto.camporee_club_id ?? enrollment.camporee_club_id,
        club_section_id: dto.club_section_id,
        judge_role: dto.judge_role,
        created_by: actorUserId,
        modified_by: actorUserId,
      },
    });

    return this.mapAssignment(created);
  }

  async updateJudgeAssignment(
    assignmentId: string,
    dto: UpdateCamporeeEventJudgeAssignmentDto,
    actorUserId: string,
  ): Promise<CamporeeEventJudgeAssignmentResponseDto> {
    const assignment =
      await this.db().camporee_event_judge_assignments.findUnique({
        where: { camporee_event_judge_assignment_id: assignmentId },
        include: { camporee_judge: { select: { user_id: true } } },
      });
    if (!assignment) {
      throw new AppNotFoundException(
        ErrorCode.CAMPOREE_SCORING_JUDGE_NOT_FOUND,
      );
    }

    const event = await this.resolveEvent(assignment.camporee_event_id);
    await this.ensureClubRegistrationClosedForEvent(event);
    if (!(await this.canManageScoring(event, actorUserId))) {
      throw new AppForbiddenException(ErrorCode.CAMPOREE_SCORING_FORBIDDEN);
    }

    // Promoting an assistant and reactivating a primary both end in an active
    // primary; removing one never does.
    const endsAsActivePrimary =
      (dto.judge_role ?? assignment.judge_role) === 'primary' &&
      (dto.active ?? assignment.active);
    if (endsAsActivePrimary) {
      await this.ensureNotOwnSection(
        assignment.camporee_judge.user_id,
        assignment.club_section_id,
      );
    }

    if (dto.judge_role === 'primary') {
      const existingPrimary =
        await this.db().camporee_event_judge_assignments.findFirst({
          where: {
            camporee_event_id: assignment.camporee_event_id,
            club_section_id: assignment.club_section_id,
            judge_role: 'primary',
            active: true,
            NOT: { camporee_event_judge_assignment_id: assignmentId },
          },
        });
      if (existingPrimary) {
        throw new AppConflictException(
          ErrorCode.CAMPOREE_SCORING_PRIMARY_JUDGE_CONFLICT,
        );
      }
    }

    const updated = await this.db().camporee_event_judge_assignments.update({
      where: { camporee_event_judge_assignment_id: assignmentId },
      data: {
        ...(dto.judge_role ? { judge_role: dto.judge_role } : {}),
        ...(dto.active !== undefined ? { active: dto.active } : {}),
        modified_by: actorUserId,
        modified_at: new Date(),
      },
    });

    return this.mapAssignment(updated);
  }

  async deactivateJudgeAssignment(
    assignmentId: string,
    actorUserId: string,
  ): Promise<CamporeeEventJudgeAssignmentResponseDto> {
    return this.updateJudgeAssignment(
      assignmentId,
      { active: false },
      actorUserId,
    );
  }

  private validateScoreItems(
    rubrics: RubricRecord[],
    dto: SubmitCamporeeEventScoreDto,
  ): void {
    if (rubrics.length === 0) {
      throw new AppBadRequestException(
        ErrorCode.CAMPOREE_SCORING_RUBRICS_REQUIRED,
      );
    }

    const rubricById = new Map(
      rubrics.map((rubric) => [rubric.camporee_event_rubric_id, rubric]),
    );
    const submittedIds = new Set(
      dto.items.map((item) => item.camporee_event_rubric_id),
    );

    if (
      submittedIds.size !== rubrics.length ||
      dto.items.length !== rubrics.length
    ) {
      throw new AppBadRequestException(
        ErrorCode.CAMPOREE_SCORING_RUBRIC_ITEM_MISMATCH,
      );
    }

    for (const item of dto.items) {
      const rubric = rubricById.get(item.camporee_event_rubric_id);
      if (!rubric) {
        throw new AppBadRequestException(
          ErrorCode.CAMPOREE_SCORING_RUBRIC_ITEM_MISMATCH,
        );
      }
      const maxPoints = this.toNumber(rubric.max_points);
      if (item.awarded_points > maxPoints) {
        throw new AppBadRequestException(
          ErrorCode.CAMPOREE_SCORING_POINTS_EXCEED_MAX,
          { awardedPoints: item.awarded_points, maxPoints },
        );
      }
    }
  }

  private ensureRubricsExist(rubrics: RubricRecord[]): void {
    if (rubrics.length === 0) {
      throw new AppBadRequestException(
        ErrorCode.CAMPOREE_SCORING_RUBRICS_REQUIRED,
      );
    }
  }

  async submitScore(
    eventId: number,
    clubSectionId: number,
    dto: SubmitCamporeeEventScoreDto,
    actorUserId: string,
    idempotencyKey?: string,
  ): Promise<CamporeeEventScoreReceiptResponseDto> {
    const event = await this.resolveEvent(eventId);
    await this.ensureClubRegistrationClosedForEvent(event);
    if (!event.scoring_enabled) {
      throw new AppBadRequestException(
        ErrorCode.CAMPOREE_SCORING_EVENT_NOT_SCORABLE,
      );
    }
    // Everyone waits for the event, the local field entering it by hand too.
    if (pendingScoringOpening(event, new Date())) {
      throw new AppConflictException(
        ErrorCode.CAMPOREE_SCORING_EVENT_NOT_STARTED,
      );
    }

    const enrollment = await this.ensureSectionEnrollment(event, clubSectionId);
    const rubrics = await this.getActiveRubrics(eventId);
    const isNoShow = dto.no_show === true;
    const submittedItems = dto.items ?? [];
    if (isNoShow) {
      this.ensureRubricsExist(rubrics);
      if (submittedItems.length > 0) {
        throw new AppBadRequestException(
          ErrorCode.CAMPOREE_SCORING_RUBRIC_ITEM_MISMATCH,
        );
      }
    } else {
      this.validateScoreItems(rubrics, { ...dto, items: submittedItems });
    }

    const primaryAssignment = await this.findPrimaryAssignment(
      eventId,
      clubSectionId,
      actorUserId,
    );
    const manualScoreSource = await this.resolveManualScoreSource(
      event,
      actorUserId,
    );

    const overrideRequested =
      dto.source === 'manual_lf' || dto.source === 'admin_override';
    let source: CamporeeScoreSource;
    let judgeAssignmentId: string | null = null;

    if (primaryAssignment && !overrideRequested) {
      // Also here: the judge may have joined the section after being assigned.
      await this.ensureNotOwnSection(actorUserId, clubSectionId);
      source = 'judge_primary';
      judgeAssignmentId = primaryAssignment.camporee_event_judge_assignment_id;
    } else if (manualScoreSource) {
      source = manualScoreSource;
    } else {
      const anyAssignment = await this.findAnyAssignmentForActor(
        eventId,
        clubSectionId,
        actorUserId,
      );
      if (anyAssignment?.judge_role === 'assistant') {
        throw new AppForbiddenException(ErrorCode.CAMPOREE_SCORING_FORBIDDEN);
      }
      throw new AppForbiddenException(ErrorCode.CAMPOREE_SCORING_FORBIDDEN);
    }

    const rubricById = new Map(
      rubrics.map((rubric) => [rubric.camporee_event_rubric_id, rubric]),
    );
    const rawAwarded = this.round2(
      isNoShow
        ? 0
        : submittedItems.reduce(
            (total, item) => total + item.awarded_points,
            0,
          ),
    );
    const totalMax = this.round2(
      rubrics.reduce(
        (total, rubric) => total + this.toNumber(rubric.max_points),
        0,
      ),
    );
    const minPoints = this.round2(this.toNumber(event.min_points ?? 0));
    const totalAwarded = this.round2(
      isNoShow
        ? minPoints
        : minPoints > 0 && rawAwarded < minPoints
          ? minPoints
          : rawAwarded,
    );
    if (totalAwarded > totalMax) {
      throw new AppBadRequestException(
        ErrorCode.CAMPOREE_SCORING_POINTS_EXCEED_MAX,
        { awardedPoints: totalAwarded, maxPoints: totalMax },
      );
    }
    const percentage =
      totalMax === 0 ? 0 : this.round2((totalAwarded / totalMax) * 100);
    const scoreStatus = isNoShow ? 'no_show' : 'scored';
    const requestHash = this.createScoreRequestHash(
      eventId,
      clubSectionId,
      { ...dto, items: submittedItems },
      source,
      scoreStatus,
    );
    const normalizedIdempotencyKey = idempotencyKey?.toLowerCase();

    try {
      return await this.prisma.$transaction(async (tx) => {
        const db = this.db(tx);
        if (normalizedIdempotencyKey) {
          const idempotencyLockIdentity = `camporee-score-idempotency:${actorUserId}:${normalizedIdempotencyKey}`;
          await db.$executeRaw(
            Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${idempotencyLockIdentity}, 0))`,
          );
        }
        await db.$executeRaw(
          Prisma.sql`SELECT pg_advisory_xact_lock(${eventId}::integer, ${clubSectionId}::integer)`,
        );

        if (normalizedIdempotencyKey) {
          const existingSubmission =
            await this.findScoreSubmissionByIdempotencyKey(
              db,
              actorUserId,
              normalizedIdempotencyKey,
            );
          if (existingSubmission) {
            return this.mapIdempotentScoreReceipt(
              existingSubmission,
              requestHash,
            );
          }
        }

        const activeResult = await db.camporee_event_section_results.findFirst({
          where: {
            camporee_event_id: eventId,
            club_section_id: clubSectionId,
            active: true,
          },
          select: {
            camporee_event_section_result_id: true,
            source_submission_id: true,
          },
        });
        const isManualSource =
          source === 'manual_lf' || source === 'admin_override';

        if (activeResult && !isManualSource) {
          throw new AppConflictException(
            ErrorCode.CAMPOREE_SCORING_RESULT_ALREADY_SUBMITTED,
          );
        }
        if (
          isManualSource &&
          (!activeResult
            ? dto.expected_active_result_id !== undefined
            : dto.expected_active_result_id !==
              activeResult.camporee_event_section_result_id)
        ) {
          throw new AppConflictException(
            ErrorCode.CAMPOREE_SCORING_RESULT_STALE,
          );
        }
        if (activeResult && isManualSource && !dto.notes?.trim()) {
          throw new AppBadRequestException(
            ErrorCode.CAMPOREE_SCORING_OVERRIDE_REASON_REQUIRED,
          );
        }

        const submission = await db.camporee_event_score_submissions.create({
          data: {
            camporee_event_id: eventId,
            camporee_club_id: enrollment.camporee_club_id,
            club_section_id: clubSectionId,
            judge_assignment_id: judgeAssignmentId,
            submitted_by: actorUserId,
            source,
            idempotency_key: normalizedIdempotencyKey ?? null,
            request_hash: normalizedIdempotencyKey ? requestHash : null,
            score_status: scoreStatus,
            is_no_show: isNoShow,
            override_of_submission_id:
              activeResult && isManualSource
                ? activeResult.source_submission_id
                : null,
            total_awarded_points: totalAwarded,
            raw_awarded_points: rawAwarded,
            minimum_adjustment_points: this.round2(totalAwarded - rawAwarded),
            total_max_points: totalMax,
            notes: dto.notes ?? null,
          },
        });

        for (const item of submittedItems) {
          const rubric = rubricById.get(item.camporee_event_rubric_id);
          await db.camporee_event_score_submission_items.create({
            data: {
              camporee_event_score_submission_id:
                submission.camporee_event_score_submission_id,
              camporee_event_rubric_id: item.camporee_event_rubric_id,
              awarded_points: item.awarded_points,
              notes: item.notes ?? null,
            },
          });
          void rubric;
        }

        await db.camporee_event_section_results.updateMany({
          where: {
            camporee_event_id: eventId,
            club_section_id: clubSectionId,
            active: true,
          },
          data: { active: false, modified_at: new Date() },
        });

        const createdResult = await db.camporee_event_section_results.create({
          data: {
            camporee_event_id: eventId,
            camporee_club_id: enrollment.camporee_club_id,
            club_section_id: clubSectionId,
            source_submission_id: submission.camporee_event_score_submission_id,
            score_status: scoreStatus,
            is_no_show: isNoShow,
            total_awarded_points: totalAwarded,
            total_max_points: totalMax,
            percentage,
            finalized_by: actorUserId,
          },
        });
        return this.mapScoreReceipt(
          {
            ...submission,
            raw_awarded_points: rawAwarded,
            minimum_adjustment_points: this.round2(totalAwarded - rawAwarded),
            total_awarded_points: totalAwarded,
            total_max_points: totalMax,
            notes: dto.notes ?? null,
            submitted_by: actorUserId,
            items: submittedItems,
          },
          createdResult,
        );
      });
    } catch (error) {
      if (
        !normalizedIdempotencyKey ||
        !this.isPrismaUniqueConstraintError(error)
      ) {
        throw error;
      }

      const existingSubmission = await this.findScoreSubmissionByIdempotencyKey(
        this.db(),
        actorUserId,
        normalizedIdempotencyKey,
      );
      if (!existingSubmission) {
        throw error;
      }
      return this.mapIdempotentScoreReceipt(existingSubmission, requestHash);
    }
  }

  async getScoringTargets(eventId: number, actorUserId: string) {
    const event = await this.resolveEvent(eventId);
    const canRead = await this.canReadScoring(event, actorUserId);
    const scopeWhere = event.local_camporee_id
      ? { camporee_id: event.local_camporee_id }
      : { union_camporee_id: event.union_camporee_id };

    if (!canRead) {
      const assigned =
        await this.db().camporee_event_judge_assignments.findFirst({
          where: {
            camporee_event_id: eventId,
            active: true,
            camporee_judge: {
              user_id: actorUserId,
              active: true,
              status: 'active',
            },
          },
        });
      if (!assigned) {
        throw new AppForbiddenException(ErrorCode.CAMPOREE_SCORING_FORBIDDEN);
      }
    }

    const rows = await this.db().camporee_clubs.findMany({
      where: {
        ...scopeWhere,
        active: true,
        status: { in: ['registered', 'approved'] },
        club_section_id: { not: null },
      },
      include: {
        club_sections: { include: { clubs: true, club_types: true } },
      },
      orderBy: { camporee_club_id: 'asc' },
    });

    const sectionIds = rows
      .map((row: { club_section_id: number | null }) => row.club_section_id)
      .filter((id: number | null): id is number => typeof id === 'number');

    const activeResults =
      sectionIds.length === 0
        ? []
        : await this.db().camporee_event_section_results.findMany({
            where: {
              camporee_event_id: eventId,
              active: true,
              club_section_id: { in: sectionIds },
            },
            select: {
              club_section_id: true,
              camporee_event_section_result_id: true,
            },
          });

    const activeResultBySection = new Map(
      activeResults.map(
        (row: {
          club_section_id: number;
          camporee_event_section_result_id: string;
        }) => [row.club_section_id, row.camporee_event_section_result_id],
      ),
    );

    const scoringOpensAt = pendingScoringOpening(event, new Date());

    return rows.map((row: any) => ({
      camporee_club_id: row.camporee_club_id,
      club_section_id: row.club_section_id,
      club_name: row.club_sections?.clubs?.name ?? null,
      section_name: row.club_sections?.club_types?.name ?? null,
      status: row.status,
      active_result_id: activeResultBySection.get(row.club_section_id) ?? null,
      scoring_opens_at: scoringOpensAt,
    }));
  }

  /**
   * Official standings, by who asks:
   * - `full`: super-admin, and admin or field/union/division roles whose
   *   territory owns the camporee, see every section with its position. A
   *   local field in its union's camporee falls to `own` with the sections
   *   of its own clubs.
   * - `district`: a pastor sees the sections of the clubs in the districts
   *   assigned to them (`district_investiture_pastors`, active rows) plus
   *   their own club sections, ranked among themselves.
   * - `own`: everyone else (club roles, members) gets only their own
   *   sections without a position, so clubs do not compete over the table.
   * Fails closed: without an authorization snapshot the caller gets its
   * (empty) own view.
   */
  async getCamporeeLeaderboard(
    scope: CamporeeScope,
    authorization?: AuthorizationSnapshot,
    actorUserId?: string,
  ): Promise<CamporeeLeaderboardResponseDto> {
    await this.ensureCamporeeExists(scope);

    const rows =
      scope.type === 'local'
        ? await this.prisma.$queryRaw<any[]>`
            SELECT
              r.camporee_club_id,
              r.club_section_id,
              c.name AS club_name,
              c.districlub_type_id AS district_id,
              ct.name AS section_name,
              SUM(r.total_awarded_points)::numeric(10,2) AS total_awarded_points,
              SUM(r.total_max_points)::numeric(10,2) AS total_max_points,
              COUNT(DISTINCT r.camporee_event_id)::int AS scored_events_count,
              CASE WHEN SUM(r.total_max_points) = 0 THEN 0
                   ELSE ROUND((SUM(r.total_awarded_points) / SUM(r.total_max_points)) * 100, 2)
              END AS percentage
            FROM camporee_event_section_results r
            JOIN camporee_events e ON e.camporee_event_id = r.camporee_event_id
            LEFT JOIN camporee_clubs cc ON cc.camporee_club_id = r.camporee_club_id
            LEFT JOIN club_sections cs ON cs.club_section_id = r.club_section_id
            LEFT JOIN club_types ct ON ct.club_type_id = cs.club_type_id
            LEFT JOIN clubs c ON c.club_id = cs.main_club_id
            WHERE r.active = TRUE
              AND e.active = TRUE
              AND e.scoring_enabled = TRUE
              AND e.local_camporee_id = ${scope.camporeeId}
            GROUP BY r.camporee_club_id, r.club_section_id, c.name, c.districlub_type_id, ct.name
            ORDER BY percentage DESC, total_awarded_points DESC, section_name ASC
          `
        : await this.prisma.$queryRaw<any[]>`
            SELECT
              r.camporee_club_id,
              r.club_section_id,
              c.name AS club_name,
              c.districlub_type_id AS district_id,
              ct.name AS section_name,
              SUM(r.total_awarded_points)::numeric(10,2) AS total_awarded_points,
              SUM(r.total_max_points)::numeric(10,2) AS total_max_points,
              COUNT(DISTINCT r.camporee_event_id)::int AS scored_events_count,
              CASE WHEN SUM(r.total_max_points) = 0 THEN 0
                   ELSE ROUND((SUM(r.total_awarded_points) / SUM(r.total_max_points)) * 100, 2)
              END AS percentage
            FROM camporee_event_section_results r
            JOIN camporee_events e ON e.camporee_event_id = r.camporee_event_id
            LEFT JOIN camporee_clubs cc ON cc.camporee_club_id = r.camporee_club_id
            LEFT JOIN club_sections cs ON cs.club_section_id = r.club_section_id
            LEFT JOIN club_types ct ON ct.club_type_id = cs.club_type_id
            LEFT JOIN clubs c ON c.club_id = cs.main_club_id
            WHERE r.active = TRUE
              AND e.active = TRUE
              AND e.scoring_enabled = TRUE
              AND e.union_camporee_id = ${scope.camporeeId}
            GROUP BY r.camporee_club_id, r.club_section_id, c.name, c.districlub_type_id, ct.name
            ORDER BY percentage DESC, total_awarded_points DESC, section_name ASC
          `;

    const ranked = rows.map((row, index) => ({
      rank: index + 1,
      district_id: row.district_id == null ? null : Number(row.district_id),
      camporee_club_id: row.camporee_club_id ?? null,
      club_section_id: Number(row.club_section_id),
      club_name: row.club_name ?? null,
      section_name: row.section_name ?? null,
      total_awarded_points: this.toNumber(row.total_awarded_points),
      total_max_points: this.toNumber(row.total_max_points),
      scored_events_count: Number(row.scored_events_count ?? 0),
      percentage: this.toNumber(row.percentage),
    }));

    const toRow = ({
      district_id: _district,
      ...row
    }: (typeof ranked)[number]) => row;

    const viewer = await this.resolveScoreViewer(
      authorization,
      actorUserId,
      scope,
    );

    if (viewer.kind === 'full') {
      return { scope, visibility: 'full', rows: ranked.map(toRow) };
    }

    const territorySectionIds = await this.territorySectionIds(
      viewer,
      ranked.map((row) => row.club_section_id),
    );
    const visible = ranked.filter((row) =>
      this.viewerSeesSection(
        viewer,
        row.club_section_id,
        row.district_id,
        territorySectionIds,
      ),
    );

    if (viewer.kind === 'district') {
      return {
        scope,
        visibility: 'district',
        rows: visible.map((row, index) => ({
          ...toRow(row),
          rank: index + 1,
        })),
      };
    }

    return {
      scope,
      visibility: 'own',
      rows: visible.map((row) => ({ ...toRow(row), rank: null })),
    };
  }

  /**
   * Points per section and per event, with the judge comments, for the
   * sections the caller may see (same rules as the leaderboard).
   */
  async getScoreBreakdown(
    scope: CamporeeScope,
    authorization?: AuthorizationSnapshot,
    actorUserId?: string,
  ): Promise<CamporeeScoreBreakdownResponseDto> {
    const leaderboard = await this.getCamporeeLeaderboard(
      scope,
      authorization,
      actorUserId,
    );

    const events = await this.db().camporee_events.findMany({
      where: {
        active: true,
        scoring_enabled: true,
        ...(scope.type === 'local'
          ? { local_camporee_id: scope.camporeeId }
          : { union_camporee_id: scope.camporeeId }),
      },
      select: {
        camporee_event_id: true,
        title: true,
        max_points: true,
        day_number: true,
        starts_at: true,
      },
      orderBy: [
        { day_number: 'asc' },
        { starts_at: 'asc' },
        { display_order: 'asc' },
        { camporee_event_id: 'asc' },
      ],
    });

    const sectionIds = leaderboard.rows.map((row) => row.club_section_id);
    const results =
      sectionIds.length === 0 || events.length === 0
        ? []
        : await this.db().camporee_event_section_results.findMany({
            where: {
              active: true,
              club_section_id: { in: sectionIds },
              camporee_event_id: {
                in: events.map(
                  (event: { camporee_event_id: number }) =>
                    event.camporee_event_id,
                ),
              },
            },
            include: OFFICIAL_RESULT_INCLUDE,
          });

    const eventOrder = new Map<number, number>(
      events.map((event: { camporee_event_id: number }, index: number) => [
        event.camporee_event_id,
        index,
      ]),
    );
    const resultsBySection = new Map<
      number,
      CamporeeScoreBreakdownResponseDto['sections'][number]['results']
    >();
    for (const result of results as any[]) {
      const list = resultsBySection.get(result.club_section_id) ?? [];
      list.push({
        camporee_event_id: result.camporee_event_id,
        ...this.mapOfficialScore(result),
      });
      resultsBySection.set(result.club_section_id, list);
    }

    return {
      scope,
      visibility: leaderboard.visibility,
      events: events.map((event: any) => ({
        camporee_event_id: event.camporee_event_id,
        title: event.title,
        max_points: event.max_points,
        day_number: event.day_number,
        starts_at: event.starts_at ?? null,
      })),
      sections: leaderboard.rows.map((row) => ({
        ...row,
        results: (resultsBySection.get(row.club_section_id) ?? []).sort(
          (left, right) =>
            (eventOrder.get(left.camporee_event_id) ?? 0) -
            (eventOrder.get(right.camporee_event_id) ?? 0),
        ),
      })),
    };
  }

  private async resolveScoreViewer(
    authorization: AuthorizationSnapshot | undefined,
    actorUserId: string | undefined,
    scope: CamporeeScope,
  ): Promise<ScoreViewer> {
    const ownSectionIds = new Set(
      (authorization?.grants.club_assignments ?? []).map(
        (assignment) => assignment.section.club_section_id,
      ),
    );

    if (this.canViewFullLeaderboard(authorization)) {
      // The role alone is not enough: the actor's territory must own the
      // camporee. A local field taking part in its union's camporee only
      // sees its own sections.
      const tier = resolveActorTerritoryScope(authorization);
      if (tier.level === 'all') return { kind: 'full' };
      if (!hasTerritorialRecorte(tier)) return { kind: 'own', ownSectionIds };
      const owner = await this.resolveCamporeeOwner(scope);
      if (this.territoryOwnsCamporee(tier, owner)) return { kind: 'full' };
      return { kind: 'own', ownSectionIds, territory: tier };
    }

    if (this.hasLeaderboardGlobalRole(authorization, [GlobalRole.PASTOR])) {
      const rows = actorUserId
        ? await this.prisma.district_investiture_pastors.findMany({
            where: { user_id: actorUserId, active: true },
            select: { districlub_type_id: true },
          })
        : [];
      return {
        kind: 'district',
        districtIds: new Set(rows.map((row) => row.districlub_type_id)),
        ownSectionIds,
      };
    }

    return { kind: 'own', ownSectionIds };
  }

  private viewerSeesSection(
    viewer: ScoreViewer,
    clubSectionId: number,
    districtId: number | null,
    territorySectionIds: ReadonlySet<number> = new Set(),
  ): boolean {
    if (viewer.kind === 'full') return true;
    if (viewer.ownSectionIds.has(clubSectionId)) return true;
    if (viewer.kind === 'own') return territorySectionIds.has(clubSectionId);
    return districtId !== null && viewer.districtIds.has(districtId);
  }

  /** Of the given sections, those whose club sits in the viewer's territory. */
  private async territorySectionIds(
    viewer: ScoreViewer,
    clubSectionIds: number[],
  ): Promise<Set<number>> {
    if (viewer.kind !== 'own' || !viewer.territory) return new Set();
    if (clubSectionIds.length === 0) return new Set();
    const rows = await this.db().club_sections.findMany({
      where: {
        club_section_id: { in: clubSectionIds },
        clubs: clubsWhereForActor(viewer.territory),
      },
      select: { club_section_id: true },
    });
    return new Set(
      rows.map((row: { club_section_id: number }) => row.club_section_id),
    );
  }

  private async resolveCamporeeOwner(
    scope: CamporeeScope,
  ): Promise<CamporeeOwner> {
    if (scope.type === 'local') {
      const camporee = await this.db().local_camporees.findUnique({
        where: { local_camporee_id: scope.camporeeId },
        select: {
          local_field_id: true,
          local_fields: {
            select: {
              union_id: true,
              unions: { select: { division_id: true } },
            },
          },
        },
      });
      return {
        localFieldId: camporee?.local_field_id ?? undefined,
        unionId: camporee?.local_fields?.union_id ?? undefined,
        divisionId: camporee?.local_fields?.unions?.division_id ?? undefined,
      };
    }

    const camporee = await this.db().union_camporees.findUnique({
      where: { union_camporee_id: scope.camporeeId },
      select: { union_id: true, unions: { select: { division_id: true } } },
    });
    return {
      unionId: camporee?.union_id ?? undefined,
      divisionId: camporee?.unions?.division_id ?? undefined,
    };
  }

  private territoryOwnsCamporee(
    tier: TerritoryCut,
    owner: CamporeeOwner,
  ): boolean {
    switch (tier.level) {
      case 'division':
        return owner.divisionId === tier.divisionId;
      case 'union':
        return owner.unionId === tier.unionId;
      case 'local_field':
        return owner.localFieldId === tier.localFieldId;
    }
  }

  private hasLeaderboardGlobalRole(
    authorization: AuthorizationSnapshot | undefined,
    roles: readonly string[],
  ): boolean {
    return (authorization?.grants.global_roles ?? []).some((grant) =>
      roles.includes(grant.role_name.toLowerCase()),
    );
  }

  private canViewFullLeaderboard(
    authorization: AuthorizationSnapshot | undefined,
  ): boolean {
    return this.hasLeaderboardGlobalRole(
      authorization,
      LEADERBOARD_FULL_VIEW_ROLES,
    );
  }

  async getMyJudgeAssignments(actorUserId: string) {
    const rows = await this.db().camporee_event_judge_assignments.findMany({
      where: {
        active: true,
        camporee_judge: {
          user_id: actorUserId,
          active: true,
          status: 'active',
        },
        camporee_event: { active: true, scoring_enabled: true },
      },
      include: {
        camporee_event: {
          include: {
            local_camporee: { select: { start_date: true, timezone: true } },
            union_camporee: { select: { start_date: true, timezone: true } },
          },
        },
        camporee_judge: true,
        club_section: { include: { clubs: true, club_types: true } },
      },
      orderBy: [{ created_at: 'desc' }],
    });

    const ownSections =
      (await this.findOwnSectionIds([actorUserId])).get(actorUserId) ?? [];
    const now = new Date();

    // The judge's list says which sections are done: an official result is
    // read only for the judge.
    const results =
      rows.length === 0
        ? []
        : await this.db().camporee_event_section_results.findMany({
            where: {
              active: true,
              camporee_event_id: {
                in: [...new Set(rows.map((row: any) => row.camporee_event_id))],
              },
              club_section_id: {
                in: [...new Set(rows.map((row: any) => row.club_section_id))],
              },
            },
            select: { camporee_event_id: true, club_section_id: true },
          });
    const scored = new Set(
      results.map(
        (result: any) =>
          `${result.camporee_event_id}:${result.club_section_id}`,
      ),
    );

    return rows.map((row: any) => ({
      ...this.mapAssignment(row),
      event_title: row.camporee_event?.title ?? null,
      club_name: row.club_section?.clubs?.name ?? null,
      section_name: row.club_section?.club_types?.name ?? null,
      can_submit_score:
        row.judge_role === 'primary' &&
        !ownSections.includes(row.club_section_id),
      has_official_score: scored.has(
        `${row.camporee_event_id}:${row.club_section_id}`,
      ),
      scoring_opens_at: row.camporee_event
        ? pendingScoringOpening(row.camporee_event, now)
        : null,
    }));
  }
}
