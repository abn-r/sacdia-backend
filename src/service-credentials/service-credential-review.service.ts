import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { getAuditCorrelationId } from '../audit-logs/audit-request-context';
import { CriticalAuditWriterService } from '../audit-logs/critical-audit-writer.service';
import { CLOCK, type Clock } from '../common/clock/clock';
import { ZonedBusinessTimeService } from '../common/clock/zoned-business-time.service';
import {
  AppConflictException,
  AppForbiddenException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import {
  ECCLESIASTICAL_YEAR_TIMEZONE,
  EcclesiasticalYearService,
  ecclesiasticalYearName,
} from '../common/services/ecclesiastical-year.service';
import {
  FILE_STORAGE_SERVICE,
  StorageBucketAlias,
  type FileStorageService,
} from '../common/services/file-storage.service';
import { displayName } from '../investiture-requests/investiture-communications.rules';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ReviewServiceCredentialsQueryDto } from './dto/review-service-credentials-query.dto';
import {
  ServiceCredentialReviewScopeService,
  type ReviewChannel,
} from '../common/authorization/service-credential-review-scope.service';
import { SERVICE_CREDENTIAL_BUCKET } from './my-service-credentials.service';
import {
  SERVICE_CREDENTIAL_DOWNLOAD_TTL_SECONDS,
  SERVICE_CREDENTIAL_EXPIRING_DAYS,
  SERVICE_CREDENTIAL_LATE_DAYS,
  addDaysToDateOnly,
  formatDateOnly,
  requireDateOnly,
  type ServiceCredentialValidityFilter,
} from './service-credentials.constants';
import {
  clubTypeSlugOf,
  fileKindOf,
  neighborsOf,
  validityOf,
  type CredentialNeighbor,
  type ServiceCredentialClubType,
  type ServiceCredentialFileKind,
  type ServiceCredentialValidity,
} from './service-credential-review.rules';

const PHOTO_URL_TTL_SECONDS = 600;

const PERSON_NAME_SELECT = {
  name: true,
  paternal_last_name: true,
  maternal_last_name: true,
} satisfies Prisma.usersSelect;

const REVIEW_SELECT = {
  credential_id: true,
  user_id: true,
  credential_type: true,
  completed_at: true,
  status: true,
  created_at: true,
  reviewed_at: true,
  reviewer_role: true,
  decision_reason: true,
  expires_at: true,
  mime_type: true,
  original_filename: true,
  reviewer: { select: PERSON_NAME_SELECT },
  owner: {
    select: {
      user_id: true,
      name: true,
      paternal_last_name: true,
      maternal_last_name: true,
      user_image: true,
    },
  },
} satisfies Prisma.service_credentialsSelect;

type ReviewRow = Prisma.service_credentialsGetPayload<{
  select: typeof REVIEW_SELECT;
}>;

const SIBLING_SELECT = {
  credential_id: true,
  user_id: true,
  credential_type: true,
  completed_at: true,
  status: true,
  created_at: true,
  reviewed_at: true,
  reviewer_role: true,
  decision_reason: true,
  expires_at: true,
  reviewer: { select: PERSON_NAME_SELECT },
} satisfies Prisma.service_credentialsSelect;

type SiblingRow = Prisma.service_credentialsGetPayload<{
  select: typeof SIBLING_SELECT;
}>;

/** Statuses a reviewer can see (a confirmed, active credential is always one of them). */
const VISIBLE_STATUSES = ['PENDING_REVIEW', 'APPROVED', 'REJECTED'] as const;

type ClubContext = {
  clubName: string | null;
  clubType: ServiceCredentialClubType | null;
  localFieldName: string | null;
  roles: string[];
};

export type OtherCredential = {
  credential_id: string;
  status: string;
  completed_at: string | null;
  submitted_at: string;
  reviewed_at: string | null;
  reviewer_name: string | null;
  reviewer_role: string | null;
  decision_reason: string | null;
  expires_at: string | null;
};

export type ReviewItem = {
  credential_id: string;
  user: { user_id: string; name: string; photo_url: string | null };
  club_name: string | null;
  type: string;
  completed_at: string | null;
  status: string;
  created_at: string;
  reviewed_at: string | null;
  reviewer_role: string | null;
  reviewer_name: string | null;
  decision_reason: string | null;
  expires_at: string | null;
  owner_roles: string[];
  club_type: ServiceCredentialClubType | null;
  local_field_name: string | null;
  file_kind: ServiceCredentialFileKind | null;
  validity: ServiceCredentialValidity | null;
  previous: CredentialNeighbor | null;
  next: CredentialNeighbor | null;
};

export type ReviewListMeta = {
  page: number;
  limit: number;
  total: number;
  counts: {
    pending: number;
    approved: number;
    rejected: number;
    approved_expiring: number;
    approved_expired: number;
  };
  pending_late: number;
  oldest_pending: { name: string; submitted_at: string } | null;
  local_fields: { id: number; name: string }[];
};

type Decision = 'APPROVED' | 'REJECTED';

/** Review of the counselor «constancia» (`/service-credentials/review`). */
@Injectable()
export class ServiceCredentialReviewService {
  private readonly logger = new Logger(ServiceCredentialReviewService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: ServiceCredentialReviewScopeService,
    @Inject(FILE_STORAGE_SERVICE)
    private readonly storage: FileStorageService,
    private readonly audit: CriticalAuditWriterService,
    private readonly notifications: NotificationsService,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly zonedTime: ZonedBusinessTimeService,
    private readonly ecclesiasticalYears: EcclesiasticalYearService,
  ) {}

  /**
   * Credentials awaiting review that the actor sees in `list` with the
   * default status: the same channels, the same `visibleWhere`, status
   * PENDING_REVIEW (this is `meta.counts.pending` with no search).
   */
  async countPending(actorId: string): Promise<number> {
    return this.prisma.service_credentials.count({
      where: await this.pendingWhere(actorId),
    });
  }

  /** Oldest of `countPending`: same `where`, one aggregate. */
  async oldestPending(actorId: string): Promise<Date | null> {
    const { _min } = await this.prisma.service_credentials.aggregate({
      where: await this.pendingWhere(actorId),
      _min: { created_at: true },
    });
    return _min.created_at;
  }

  private async pendingWhere(
    actorId: string,
  ): Promise<Prisma.service_credentialsWhereInput> {
    const channels = await this.scope.resolveChannels(actorId);
    const base = await this.visibleWhere(actorId, channels);
    return { AND: [base, { status: 'PENDING_REVIEW' }] };
  }

  async list(actorId: string, query: ReviewServiceCredentialsQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const status = query.status ?? 'PENDING_REVIEW';
    const channels = await this.scope.resolveChannels(actorId);
    const base = await this.visibleWhere(actorId, channels, {
      search: query.search,
      localFieldId: query.local_field_id,
    });
    const unfiltered = await this.visibleWhere(actorId, channels);
    const today = this.today();
    const horizon = addDaysToDateOnly(today, SERVICE_CREDENTIAL_EXPIRING_DAYS);
    const validity =
      status === 'APPROVED'
        ? this.validityWhere(query.validity ?? 'all', today, horizon)
        : null;
    const listWhere: Prisma.service_credentialsWhereInput = {
      AND: validity ? [base, { status }, validity] : [base, { status }],
    };
    const lateBefore = new Date(
      this.clock.now().getTime() -
        SERVICE_CREDENTIAL_LATE_DAYS * 24 * 60 * 60 * 1000,
    );
    const pendingWhere: Prisma.service_credentialsWhereInput = {
      AND: [unfiltered, { status: 'PENDING_REVIEW' }],
    };

    const [rows, total, grouped, expiring, expired, late, oldest, localFields] =
      await Promise.all([
        this.prisma.service_credentials.findMany({
          where: listWhere,
          orderBy:
            status === 'PENDING_REVIEW'
              ? [{ created_at: 'asc' }]
              : [{ reviewed_at: 'desc' }, { created_at: 'desc' }],
          skip: (page - 1) * limit,
          take: limit,
          select: REVIEW_SELECT,
        }),
        this.prisma.service_credentials.count({ where: listWhere }),
        this.prisma.service_credentials.groupBy({
          by: ['status'],
          where: base,
          _count: { _all: true },
        }),
        this.prisma.service_credentials.count({
          where: {
            AND: [
              base,
              { status: 'APPROVED' },
              this.validityWhere('expiring', today, horizon) ?? {},
            ],
          },
        }),
        this.prisma.service_credentials.count({
          where: {
            AND: [
              base,
              { status: 'APPROVED' },
              this.validityWhere('expired', today, horizon) ?? {},
            ],
          },
        }),
        this.prisma.service_credentials.count({
          where: { AND: [pendingWhere, { created_at: { lte: lateBefore } }] },
        }),
        this.prisma.service_credentials.findFirst({
          where: pendingWhere,
          orderBy: [{ created_at: 'asc' }],
          select: { created_at: true, owner: { select: PERSON_NAME_SELECT } },
        }),
        this.prisma.local_fields.findMany({
          where: {
            clubs: {
              some: {
                club_sections: { some: this.scope.sectionsWhere(channels) },
              },
            },
          },
          orderBy: [{ name: 'asc' }],
          select: { local_field_id: true, name: true },
        }),
      ]);

    const counts = {
      pending: 0,
      approved: 0,
      rejected: 0,
      approved_expiring: expiring,
      approved_expired: expired,
    };
    for (const group of grouped) {
      if (group.status === 'PENDING_REVIEW') counts.pending = group._count._all;
      if (group.status === 'APPROVED') counts.approved = group._count._all;
      if (group.status === 'REJECTED') counts.rejected = group._count._all;
    }

    const { items } = await this.toItems(rows, channels);
    const meta: ReviewListMeta = {
      page,
      limit,
      total,
      counts,
      pending_late: late,
      oldest_pending: oldest
        ? {
            name: displayName(oldest.owner),
            submitted_at: oldest.created_at.toISOString(),
          }
        : null,
      local_fields: localFields.map((field) => ({
        id: field.local_field_id,
        name: field.name,
      })),
    };
    return { items, meta };
  }

  async getDetail(actorId: string, credentialId: string) {
    const channels = await this.scope.resolveChannels(actorId);
    const base = await this.visibleWhere(actorId, channels);
    const row = await this.prisma.service_credentials.findFirst({
      where: { AND: [base, { credential_id: credentialId }] },
      select: { ...REVIEW_SELECT, object_key: true },
    });
    if (!row) {
      throw new AppNotFoundException(ErrorCode.SERVICE_CREDENTIAL_NOT_FOUND);
    }
    const { items, siblings } = await this.toItems([row], channels);
    const [item] = items;
    const fileUrl = row.object_key
      ? await this.storage.getSignedDownloadUrl(
          SERVICE_CREDENTIAL_BUCKET,
          row.object_key,
          { expiresInSeconds: SERVICE_CREDENTIAL_DOWNLOAD_TTL_SECONDS },
        )
      : null;
    const other_credentials: OtherCredential[] = siblings
      .filter((sibling) => sibling.credential_id !== row.credential_id)
      .map((sibling) => ({
        credential_id: sibling.credential_id,
        status: sibling.status,
        completed_at: formatDateOnly(sibling.completed_at),
        submitted_at: sibling.created_at.toISOString(),
        reviewed_at: sibling.reviewed_at
          ? sibling.reviewed_at.toISOString()
          : null,
        reviewer_name: sibling.reviewer ? displayName(sibling.reviewer) : null,
        reviewer_role: sibling.reviewer_role,
        decision_reason: sibling.decision_reason,
        expires_at: formatDateOnly(sibling.expires_at),
      }));
    return {
      ...item,
      current_year: await this.currentYearView(),
      file_url: fileUrl,
      file_name: row.original_filename,
      mime_type: row.mime_type,
      other_credentials,
    };
  }

  /**
   * `input.expires_at` is accepted for installed app versions and ignored:
   * the ecclesiastical year in force at approval sets the validity.
   */
  approve(
    actorId: string,
    credentialId: string,
    _input: { expires_at?: string } = {},
  ) {
    return this.decide(actorId, credentialId, 'APPROVED', {});
  }

  reject(actorId: string, credentialId: string, input: { reason: string }) {
    return this.decide(actorId, credentialId, 'REJECTED', {
      reason: input.reason,
    });
  }

  private async decide(
    actorId: string,
    credentialId: string,
    decision: Decision,
    input: { reason?: string },
  ) {
    const row = await this.prisma.service_credentials.findFirst({
      where: {
        credential_id: credentialId,
        active: true,
        upload_status: 'CONFIRMED',
      },
      select: {
        credential_id: true,
        user_id: true,
        credential_type: true,
        status: true,
      },
    });
    if (!row) {
      throw new AppNotFoundException(ErrorCode.SERVICE_CREDENTIAL_NOT_FOUND);
    }
    if (row.user_id === actorId) {
      throw new AppForbiddenException(ErrorCode.SERVICE_CREDENTIAL_SELF_REVIEW);
    }
    const channels = await this.scope.resolveChannels(actorId);
    const reviewerRole = await this.scope.findReviewerRole(
      channels,
      row.user_id,
    );
    if (!reviewerRole) {
      throw new AppNotFoundException(ErrorCode.SERVICE_CREDENTIAL_NOT_FOUND);
    }
    if (row.status !== 'PENDING_REVIEW') {
      throw new AppConflictException(ErrorCode.SERVICE_CREDENTIAL_NOT_PENDING);
    }

    // The year in force at approval, whatever the course date; the service
    // throws 404 (no year) or 409 (ambiguous).
    const expiresAt: Date | null =
      decision === 'APPROVED'
        ? (await this.ecclesiasticalYears.getCurrentYear()).end_date
        : null;

    const now = this.clock.now();
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.service_credentials.updateMany({
        where: {
          credential_id: credentialId,
          active: true,
          upload_status: 'CONFIRMED',
          status: 'PENDING_REVIEW',
        },
        data: {
          status: decision,
          reviewed_by_id: actorId,
          reviewer_role: reviewerRole,
          reviewed_at: now,
          decision_reason:
            decision === 'REJECTED' ? (input.reason ?? null) : null,
          expires_at: decision === 'APPROVED' ? expiresAt : null,
        },
      });
      if (claimed.count !== 1) {
        throw new AppConflictException(
          ErrorCode.SERVICE_CREDENTIAL_NOT_PENDING,
        );
      }
      await this.audit.write(tx, {
        entityType: 'service_credentials',
        entityId: credentialId,
        action:
          decision === 'APPROVED'
            ? 'SERVICE_CREDENTIAL_APPROVED'
            : 'SERVICE_CREDENTIAL_REJECTED',
        eventKey: `service-credential:${decision.toLowerCase()}:${credentialId}`,
        actor: {
          kind: 'user',
          userId: actorId,
          roleName: reviewerRole,
          scope: { reviewer_role: reviewerRole },
        },
        target: {
          userId: row.user_id,
          scope: {
            credential_type: row.credential_type,
          },
        },
        before: { status: 'PENDING_REVIEW' },
        after: {
          status: decision,
          expires_at: formatDateOnly(
            decision === 'APPROVED' ? expiresAt : null,
          ),
          reason: decision === 'REJECTED' ? (input.reason ?? null) : null,
        },
        summary:
          decision === 'APPROVED'
            ? 'Constancia de consejería aprobada'
            : 'Constancia de consejería rechazada',
        effectiveAt: now,
        correlationId: getAuditCorrelationId() ?? randomUUID(),
        result: 'succeeded',
      });
    });

    this.notifyOwner(row.user_id, credentialId, decision, input.reason);
    return this.getDetail(actorId, credentialId);
  }

  /**
   * The year approval would use today; null when none or several cover today
   * (approve fails with those two errors, the detail just reports no year).
   */
  private async currentYearView(): Promise<{
    name: string;
    ends_on: string;
  } | null> {
    try {
      const year = await this.ecclesiasticalYears.getCurrentYear();
      return {
        name: ecclesiasticalYearName(year),
        ends_on: formatDateOnly(year.end_date)!,
      };
    } catch (error) {
      if (
        error instanceof AppNotFoundException ||
        error instanceof AppConflictException
      ) {
        return null;
      }
      throw error;
    }
  }

  /** Fire-and-forget: the transport failing never breaks the review. */
  private notifyOwner(
    ownerId: string,
    credentialId: string,
    decision: Decision,
    reason?: string,
  ): void {
    const approved = decision === 'APPROVED';
    void this.notifications.notifySafe(
      ownerId,
      approved
        ? 'Constancia de consejería aprobada'
        : 'Constancia de consejería rechazada',
      approved
        ? 'Tu constancia de consejería fue aprobada.'
        : `Tu constancia de consejería fue rechazada${reason ? `: ${reason}` : '.'}`,
      {
        type: 'service_credential',
        entity_id: credentialId,
        action: approved ? 'approved' : 'rejected',
      },
      'service-credentials:reviewed',
    );
  }

  /** Approved credentials by validity; null when the filter is `all`. */
  private validityWhere(
    filter: ServiceCredentialValidityFilter,
    today: string,
    horizon: string,
  ): Prisma.service_credentialsWhereInput | null {
    const todayDate = requireDateOnly(today);
    const horizonDate = requireDateOnly(horizon);
    if (filter === 'expired') return { expires_at: { lt: todayDate } };
    if (filter === 'expiring') {
      return { expires_at: { gte: todayDate, lte: horizonDate } };
    }
    return null;
  }

  /**
   * Confirmed, active credentials of other people inside the actor's scope.
   * `search`: each word matches the person's name or last names, or the name of
   * a club they belong to inside the scope. `localFieldId`: the person belongs,
   * inside the scope, to a club of that local field (out of scope: no rows).
   */
  private async visibleWhere(
    actorId: string,
    channels: ReviewChannel[],
    filters: { search?: string; localFieldId?: number } = {},
  ): Promise<Prisma.service_credentialsWhereInput> {
    const clauses: Prisma.service_credentialsWhereInput[] = [
      {
        active: true,
        upload_status: 'CONFIRMED',
        user_id: { not: actorId },
      },
      await this.scope.ownerInScopeWhere(channels),
    ];
    const terms = (filters.search ?? '')
      .split(/\s+/)
      .filter((term) => term.length > 0);
    if (filters.localFieldId !== undefined) {
      const inField = await this.scope.ownerClubWhere(channels, {
        local_field_id: filters.localFieldId,
      });
      clauses.push(
        inField ? { owner: inField } : { credential_id: { in: [] } },
      );
    }
    for (const term of terms) {
      const contains = { contains: term, mode: 'insensitive' as const };
      const byClub = await this.scope.ownerClubWhere(channels, {
        name: contains,
      });
      clauses.push({
        owner: {
          OR: [
            { name: contains },
            { paternal_last_name: contains },
            { maternal_last_name: contains },
            ...(byClub ? [byClub] : []),
          ],
        },
      });
    }
    return { AND: clauses };
  }

  private async toItems(
    rows: ReviewRow[],
    channels: ReviewChannel[],
  ): Promise<{ items: ReviewItem[]; siblings: SiblingRow[] }> {
    if (rows.length === 0) return { items: [], siblings: [] };
    const userIds = [...new Set(rows.map((row) => row.user_id))];
    const [contexts, siblings, photos] = await Promise.all([
      this.clubContexts(userIds, channels),
      this.visibleCredentialsOf(userIds),
      Promise.all(rows.map((row) => this.signPhoto(row.owner.user_image))),
    ]);
    const today = this.today();
    const horizon = addDaysToDateOnly(today, SERVICE_CREDENTIAL_EXPIRING_DAYS);
    const items = rows.map((row, index): ReviewItem => {
      const context = contexts.get(row.user_id);
      const { previous, next } = neighborsOf(
        row,
        siblings.filter(
          (sibling) =>
            sibling.user_id === row.user_id &&
            sibling.credential_type === row.credential_type,
        ),
      );
      return {
        credential_id: row.credential_id,
        user: {
          user_id: row.owner.user_id,
          name: displayName(row.owner),
          photo_url: photos[index],
        },
        club_name: context?.clubName ?? null,
        type: row.credential_type,
        completed_at: formatDateOnly(row.completed_at),
        status: row.status,
        created_at: row.created_at.toISOString(),
        reviewed_at: row.reviewed_at ? row.reviewed_at.toISOString() : null,
        reviewer_role: row.reviewer_role,
        reviewer_name: row.reviewer ? displayName(row.reviewer) : null,
        decision_reason: row.decision_reason,
        expires_at: formatDateOnly(row.expires_at),
        owner_roles: context?.roles ?? [],
        club_type: context?.clubType ?? null,
        local_field_name: context?.localFieldName ?? null,
        file_kind: fileKindOf(row.mime_type, row.original_filename),
        validity:
          row.status === 'APPROVED'
            ? validityOf(row.expires_at, today, horizon)
            : null,
        previous,
        next,
      };
    });
    return { items, siblings };
  }

  /** Every visible credential of these people, newest first (one query). */
  private visibleCredentialsOf(userIds: string[]): Promise<SiblingRow[]> {
    return this.prisma.service_credentials.findMany({
      where: {
        user_id: { in: userIds },
        active: true,
        upload_status: 'CONFIRMED',
        status: { in: [...VISIBLE_STATUSES] },
      },
      orderBy: [{ created_at: 'desc' }],
      select: SIBLING_SELECT,
    });
  }

  /**
   * Per person, in one query: the club they are reviewed through (latest
   * assignment inside the scope), its section type and local field, and the
   * roles of their active assignments of the current year inside the scope.
   */
  private async clubContexts(
    userIds: string[],
    channels: ReviewChannel[],
  ): Promise<Map<string, ClubContext>> {
    const contexts = new Map<string, ClubContext>();
    const membership = await this.scope.membershipWhere(channels);
    if (!membership) return contexts;
    const assignments = await this.prisma.club_role_assignments.findMany({
      where: { user_id: { in: userIds }, ...membership },
      orderBy: [{ start_date: 'desc' }],
      select: {
        user_id: true,
        roles: { select: { role_name: true } },
        club_sections: {
          select: {
            club_types: { select: { name: true } },
            clubs: {
              select: {
                name: true,
                local_fields: { select: { name: true } },
              },
            },
          },
        },
      },
    });
    for (const assignment of assignments) {
      let context = contexts.get(assignment.user_id);
      if (!context) {
        const club = assignment.club_sections?.clubs;
        context = {
          clubName: club?.name ?? null,
          clubType: clubTypeSlugOf(assignment.club_sections?.club_types?.name),
          localFieldName: club?.local_fields?.name ?? null,
          roles: [],
        };
        contexts.set(assignment.user_id, context);
      }
      const role = assignment.roles?.role_name;
      if (role && !context.roles.includes(role)) context.roles.push(role);
    }
    return contexts;
  }

  private async signPhoto(value: string | null): Promise<string | null> {
    if (!value) return null;
    try {
      return await this.storage.getSignedDownloadUrl(
        StorageBucketAlias.USER_PROFILES,
        value,
        { expiresInSeconds: PHOTO_URL_TTL_SECONDS },
      );
    } catch (error) {
      this.logger.warn(
        `Failed to sign reviewer photo: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  private today(): string {
    return this.zonedTime.businessDate(
      this.clock.now(),
      ECCLESIASTICAL_YEAR_TIMEZONE,
    );
  }
}
