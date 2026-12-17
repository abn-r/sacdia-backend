import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ageAt } from '../common/age/age.util';
import { ecclesiasticalYearName } from '../common/services/ecclesiastical-year.service';
import { guideMajorInvestitureYear } from '../club-role-eligibility/guide-major-investiture-year';
import { CertificateBulkImportApplicationService } from './certificate-bulk-imports-application.service';
import { CertificateImportReviewNotifier } from './certificate-import-review-notifier';
import {
  civilDateFromDbDate,
  classifyCertificateImportYear,
  utcCivilDate,
} from './certificate-import-year-resolver.service';
import {
  assertClassCertificateHistoricalAge,
  ecclesiasticalYearIdsCovering,
  lockInvestitureYearsAscending,
} from './class-certificate-historical-age';
import {
  guardCertificateApprovalAuthorization,
  pendingAuthorizationYearIds,
  rejectSameYearLiveAuthorization,
} from './class-certificate-live-authorization';
import type { CreateInstitutionalCertificateRequestDto } from './dto/create-institutional-certificate-request.dto';
import type { InstitutionalRequestSort } from './dto/list-institutional-certificate-requests-query.dto';
import type {
  ApproveInstitutionalCertificateRequestDto,
  RejectInstitutionalCertificateRequestDto,
} from './dto/review-institutional-certificate-request.dto';
import { CertificateBulkImportItemStatus } from './certificate-bulk-imports.types';
import { INSTITUTIONAL_CLASS_ASSET_CODES } from './institutional-class-codes';
import { escapeLikeWildcards } from '../common/utils/escape-like';
import { GlobalRole } from '../common/authorization/roles';

type InstitutionalStore = Pick<
  Prisma.TransactionClient,
  | 'institutional_certificate_requests'
  | 'institutional_certificate_request_events'
  | 'certificate_bulk_import_items'
  | 'certificate_bulk_import_batches'
  | 'certificate_bulk_import_item_events'
  | '$queryRawUnsafe'
>;

const GUIDE_MAJOR_ASSET_CODE = 'GM-01';

const OPEN_STATUSES = ['PENDING_REVIEW', 'APPROVED'] as const;

type PersonName = {
  name: string | null;
  paternal_last_name: string | null;
  maternal_last_name: string | null;
};

type YearRow = {
  year_id: number;
  start_date: Date;
  end_date: Date;
};

type LocalFieldRow = { local_field_id: number; name: string };

type RequestRow = {
  request_id: string;
  user_id: string;
  class_id: number;
  file_id: string;
  batch_id?: string | null;
  item_id?: string | null;
  status: string;
  source?: string;
  revision: number;
  completed_at: Date;
  ecclesiastical_year_id: number | null;
  decision_reason: string | null;
  reviewed_at: Date | null;
  reviewed_by_id?: string | null;
  created_at?: Date;
  predecessor_request_id?: string | null;
  class?: {
    asset_code: string | null;
    name: string;
    minimum_age?: number | null;
  } | null;
  user?:
    | (PersonName & {
        birthday?: Date | null;
        local_field_id?: number | null;
        local_fields?: LocalFieldRow | null;
        club_role_assignments?: Array<{
          club_sections?: {
            club_type_id: number;
            club_types?: { name: string } | null;
            clubs?: { club_id: number; name: string } | null;
          } | null;
        }>;
      })
    | null;
  batch?: {
    local_field_id: number | null;
    local_field?: LocalFieldRow | null;
  } | null;
  year?: YearRow | null;
  reviewed_by?: PersonName | null;
  file?: {
    file_id: string;
    file_name: string;
    file_type: string;
    page_count?: number | null;
    uploaded_at?: Date | null;
  } | null;
  item?: { source_page: number | null } | null;
  events?: Array<{
    event_id: string;
    action: string;
    comment: string | null;
    revision: number;
    created_at: Date;
    performed_by?: PersonName | null;
  }>;
};

const PERSON_NAME_SELECT = {
  name: true,
  paternal_last_name: true,
  maternal_last_name: true,
} as const;

const LOCAL_FIELD_SELECT = { local_field_id: true, name: true } as const;

const REQUEST_INCLUDE = {
  class: { select: { asset_code: true, name: true, minimum_age: true } },
  user: {
    select: {
      ...PERSON_NAME_SELECT,
      birthday: true,
      local_field_id: true,
      local_fields: { select: LOCAL_FIELD_SELECT },
      // Club of the most recent active club assignment.
      club_role_assignments: {
        where: { active: true, club_section_id: { not: null } },
        orderBy: { start_date: 'desc' as const },
        take: 1,
        select: {
          club_sections: {
            select: {
              club_type_id: true,
              club_types: { select: { name: true } },
              clubs: { select: { club_id: true, name: true } },
            },
          },
        },
      },
    },
  },
  batch: {
    select: {
      local_field_id: true,
      local_field: { select: LOCAL_FIELD_SELECT },
    },
  },
  year: { select: { year_id: true, start_date: true, end_date: true } },
  reviewed_by: { select: PERSON_NAME_SELECT },
  file: {
    select: {
      file_id: true,
      file_name: true,
      file_type: true,
      page_count: true,
      uploaded_at: true,
    },
  },
  item: { select: { source_page: true } },
  events: {
    orderBy: { created_at: 'asc' as const },
    include: { performed_by: { select: PERSON_NAME_SELECT } },
  },
} satisfies Prisma.institutional_certificate_requestsInclude;

function fullName(person: PersonName | null | undefined): string {
  return [person?.name, person?.paternal_last_name, person?.maternal_last_name]
    .filter(Boolean)
    .join(' ');
}

const REVIEW_STATUSES = new Set(['PENDING_REVIEW', 'APPROVED', 'REJECTED']);

function isOpenRequestConflict(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'P2002'
  );
}

@Injectable()
export class InstitutionalCertificateRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly application: CertificateBulkImportApplicationService,
    @Optional()
    private readonly notifier: CertificateImportReviewNotifier | null = null,
  ) {}

  async submit(userId: string, dto: CreateInstitutionalCertificateRequestDto) {
    const completedAt = utcCivilDate(dto.completed_at);
    const klass = await this.prisma.classes.findUnique({
      where: { class_id: dto.class_id },
      select: { class_id: true, asset_code: true, name: true, active: true },
    });
    if (!INSTITUTIONAL_CLASS_ASSET_CODES.has(klass?.asset_code ?? '')) {
      throw new BadRequestException(
        'CERTIFICATE_IMPORT_CLASS_NOT_INSTITUTIONAL',
      );
    }

    const file = await this.prisma.certificate_bulk_import_files.findFirst({
      where: { file_id: dto.file_id, active: true },
      select: {
        file_id: true,
        upload_status: true,
        object_key: true,
        batch: { select: { user_id: true, batch_id: true } },
      },
    });
    if (!file || file.batch.user_id !== userId) {
      throw new NotFoundException('CERTIFICATE_IMPORT_FILE_NOT_FOUND');
    }
    if (file.upload_status !== 'CONFIRMED' || !file.object_key) {
      throw new BadRequestException('CERTIFICATE_IMPORT_FILE_NOT_CONFIRMED');
    }

    const existing =
      await this.prisma.institutional_certificate_requests.findFirst({
        where: {
          user_id: userId,
          class_id: dto.class_id,
          file_id: dto.file_id,
          completed_at: completedAt,
          active: true,
          status: { in: [...OPEN_STATUSES] },
        },
        include: REQUEST_INCLUDE,
      });
    if (existing) {
      return this.viewOne(existing, null, true);
    }

    const predecessor =
      await this.prisma.institutional_certificate_requests.findFirst({
        where: {
          user_id: userId,
          class_id: dto.class_id,
          file_id: dto.file_id,
          status: 'REJECTED',
          active: true,
        },
        orderBy: { created_at: 'desc' },
        select: { request_id: true },
      });

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const yearIds = await ecclesiasticalYearIdsCovering(tx, [completedAt]);
        await lockInvestitureYearsAscending(tx, yearIds);
        const age = await assertClassCertificateHistoricalAge(
          tx,
          {
            userId,
            classId: dto.class_id,
            completedAt: completedAt,
          },
          { skipYearAdvisory: true },
        );
        await rejectSameYearLiveAuthorization(tx as never, {
          userId,
          classId: dto.class_id,
          certificateYearId: age.yearId,
        });
        const request = await tx.institutional_certificate_requests.create({
          data: {
            user_id: userId,
            class_id: dto.class_id,
            file_id: dto.file_id,
            batch_id: file.batch.batch_id,
            source: dto.source ?? 'MANUAL',
            completed_at: completedAt,
            ecclesiastical_year_id: age.yearId,
            predecessor_request_id: predecessor?.request_id,
          },
          include: REQUEST_INCLUDE,
        });
        await tx.certificate_bulk_import_files.update({
          where: { file_id: file.file_id },
          data: { jurisdiction: 'INSTITUTIONAL' },
        });
        await tx.institutional_certificate_request_events.create({
          data: {
            request_id: request.request_id,
            action: 'REQUEST_SUBMITTED',
            performed_by_id: userId,
            revision: 0,
          },
        });
        return request;
      });

      return this.viewOne(created, null, true);
    } catch (error) {
      if (!isOpenRequestConflict(error)) {
        throw error;
      }
      const winner =
        await this.prisma.institutional_certificate_requests.findFirst({
          where: {
            user_id: userId,
            class_id: dto.class_id,
            file_id: dto.file_id,
            completed_at: completedAt,
            active: true,
            status: { in: [...OPEN_STATUSES] },
          },
          include: REQUEST_INCLUDE,
        });
      if (!winner) {
        throw error;
      }
      return this.viewOne(winner, null, true);
    }
  }

  async listMine(userId: string, page = 1, limit = 20) {
    return this.list({ user_id: userId }, page, limit, {
      reviewerId: null,
      sort: 'newest',
    });
  }

  async getMine(userId: string, requestId: string) {
    const request = await this.findVisible(requestId);
    if (request.user_id !== userId) {
      throw new NotFoundException('CERTIFICATE_IMPORT_REQUEST_NOT_FOUND');
    }
    return this.viewOne(request, null, true);
  }

  /**
   * Requests awaiting review: what `listForReview` returns for
   * `status=PENDING_REVIEW` with no other filter (`list` adds `active: true`).
   */
  async countPendingReview(reviewerId: string): Promise<number> {
    await this.assertSuperAdmin(reviewerId);
    return this.prisma.institutional_certificate_requests.count({
      where: this.pendingReviewWhere(),
    });
  }

  /** Oldest of `countPendingReview`: same `where`, one aggregate. */
  async oldestPendingReview(reviewerId: string): Promise<Date | null> {
    await this.assertSuperAdmin(reviewerId);
    const { _min } =
      await this.prisma.institutional_certificate_requests.aggregate({
        where: this.pendingReviewWhere(),
        _min: { created_at: true },
      });
    return _min.created_at;
  }

  private pendingReviewWhere(): Prisma.institutional_certificate_requestsWhereInput {
    return { status: 'PENDING_REVIEW', active: true };
  }

  async listForReview(
    reviewerId: string,
    page = 1,
    limit = 20,
    filters: {
      status?: string;
      classId?: number;
      localFieldId?: number;
      q?: string;
      sort?: InstitutionalRequestSort;
    } = {},
  ) {
    await this.assertSuperAdmin(reviewerId);
    if (filters.status && !REVIEW_STATUSES.has(filters.status)) {
      throw new BadRequestException('CERTIFICATE_IMPORT_STATUS_INVALID');
    }
    const rawQ = filters.q?.trim();
    const q = rawQ ? escapeLikeWildcards(rawQ) : rawQ;
    const where: Prisma.institutional_certificate_requestsWhereInput = {
      ...(filters.classId ? { class_id: filters.classId } : {}),
      ...(q
        ? {
            user: {
              OR: [
                { name: { contains: q, mode: 'insensitive' as const } },
                {
                  paternal_last_name: {
                    contains: q,
                    mode: 'insensitive' as const,
                  },
                },
                {
                  maternal_last_name: {
                    contains: q,
                    mode: 'insensitive' as const,
                  },
                },
              ],
            },
          }
        : {}),
      // Same precedence as the view: the applicant's field, else the batch's.
      ...(filters.localFieldId
        ? {
            AND: [
              {
                OR: [
                  { user: { local_field_id: filters.localFieldId } },
                  {
                    user: { local_field_id: null },
                    batch: { local_field_id: filters.localFieldId },
                  },
                ],
              },
            ],
          }
        : {}),
    };
    const sort: InstitutionalRequestSort =
      filters.sort ??
      (filters.status === 'PENDING_REVIEW' ? 'oldest' : 'newest');
    return this.list(
      {
        ...where,
        ...(filters.status
          ? { status: filters.status as 'PENDING_REVIEW' }
          : {}),
      },
      page,
      limit,
      { reviewerId, sort, countsWhere: where },
    );
  }

  async getForReview(reviewerId: string, requestId: string) {
    await this.assertSuperAdmin(reviewerId);
    const request = await this.findVisible(requestId);
    return this.viewOne(request, reviewerId, true);
  }

  async approve(
    reviewerId: string,
    requestId: string,
    dto: ApproveInstitutionalCertificateRequestDto,
  ) {
    await this.assertSuperAdmin(reviewerId);
    const decided = await this.prisma.$transaction(async (tx) => {
      await this.lockRequest(tx, requestId);
      const current = await this.findVisible(requestId, tx);
      this.assertNotSelfReview(reviewerId, current);
      if (current.status === 'APPROVED') {
        return null;
      }
      if (current.status === 'REJECTED') {
        throw new BadRequestException('CERTIFICATE_IMPORT_DECISION_IMMUTABLE');
      }
      const coveredYears = await ecclesiasticalYearIdsCovering(tx, [
        current.completed_at,
      ]);
      const pendingYears = await pendingAuthorizationYearIds(
        tx as never,
        current.user_id,
        current.class_id,
      );
      const heldYearIds = new Set([...coveredYears, ...pendingYears]);
      await lockInvestitureYearsAscending(tx, [...heldYearIds]);
      const age = await assertClassCertificateHistoricalAge(
        tx,
        {
          userId: current.user_id,
          classId: current.class_id,
          completedAt: current.completed_at,
        },
        { skipYearAdvisory: true },
      );
      await guardCertificateApprovalAuthorization(tx as never, {
        userId: current.user_id,
        classId: current.class_id,
        certificateYearId: age.yearId,
        heldYearIds,
      });
      await this.decide(tx, reviewerId, current, dto.expected_revision, {
        status: 'APPROVED',
        ecclesiastical_year_id: age.yearId,
        decision_reason: dto.comment ?? null,
        action: 'REQUEST_APPROVED',
      });
      return current;
    });
    if (decided?.batch_id) {
      await this.notifier?.afterDecision(decided.batch_id, 'approved');
    }
    return this.viewOne(await this.findVisible(requestId), reviewerId, false);
  }

  async reject(
    reviewerId: string,
    requestId: string,
    dto: RejectInstitutionalCertificateRequestDto,
  ) {
    await this.assertSuperAdmin(reviewerId);
    const decided = await this.prisma.$transaction(async (tx) => {
      await this.lockRequest(tx, requestId);
      const current = await this.findVisible(requestId, tx);
      this.assertNotSelfReview(reviewerId, current);
      if (current.status === 'REJECTED') {
        return null;
      }
      if (current.status === 'APPROVED') {
        throw new BadRequestException('CERTIFICATE_IMPORT_DECISION_IMMUTABLE');
      }
      if (!dto.reason?.trim()) {
        throw new BadRequestException(
          'CERTIFICATE_IMPORT_REJECTION_REASON_REQUIRED',
        );
      }
      await this.decide(tx, reviewerId, current, dto.expected_revision, {
        status: 'REJECTED',
        decision_reason: dto.reason.trim(),
        action: 'REQUEST_REJECTED',
      });
      return current;
    });
    if (decided?.batch_id) {
      await this.notifier?.afterDecision(decided.batch_id, 'rejected', {
        title: decided.class?.name ?? '',
        reason: dto.reason.trim(),
      });
    }
    return this.viewOne(await this.findVisible(requestId), reviewerId, false);
  }

  private async lockRequest(tx: InstitutionalStore, requestId: string) {
    if (typeof tx.$queryRawUnsafe === 'function') {
      await tx.$queryRawUnsafe(
        `SELECT request_id FROM institutional_certificate_requests
         WHERE request_id = $1::uuid
         FOR UPDATE`,
        requestId,
      );
    }
  }

  /** D7: nobody decides the certificate they submitted themselves. */
  private assertNotSelfReview(reviewerId: string, request: RequestRow) {
    if (request.user_id === reviewerId) {
      throw new ForbiddenException(
        'CERTIFICATE_IMPORT_INSTITUTIONAL_SELF_REVIEW',
      );
    }
  }

  /**
   * Stores the decision and, in the same transaction, mirrors it on the
   * import row the request came from (when it has one) and recomputes the
   * batch status. No member notification: field decisions emit none either.
   */
  private async decide(
    db: InstitutionalStore,
    reviewerId: string,
    current: RequestRow,
    expectedRevision: number,
    change: {
      status: 'APPROVED' | 'REJECTED';
      ecclesiastical_year_id?: number;
      decision_reason: string | null;
      action: string;
    },
  ) {
    if (current.revision !== expectedRevision) {
      throw new BadRequestException('CERTIFICATE_IMPORT_REVISION_CONFLICT');
    }

    const reviewedAt = new Date();
    const updated = await db.institutional_certificate_requests.updateMany({
      where: {
        request_id: current.request_id,
        status: 'PENDING_REVIEW',
        revision: expectedRevision,
      },
      data: {
        status: change.status,
        ecclesiastical_year_id: change.ecclesiastical_year_id,
        decision_reason: change.decision_reason,
        reviewed_by_id: reviewerId,
        reviewed_at: reviewedAt,
        revision: expectedRevision + 1,
      },
    });
    if (updated.count !== 1) {
      throw new BadRequestException('CERTIFICATE_IMPORT_REVISION_CONFLICT');
    }

    await db.institutional_certificate_request_events.create({
      data: {
        request_id: current.request_id,
        action: change.action,
        performed_by_id: reviewerId,
        comment: change.decision_reason,
        revision: expectedRevision + 1,
      },
    });

    if (current.item_id) {
      await this.syncImportItem(db, reviewerId, current, change, reviewedAt);
    }
  }

  private async syncImportItem(
    db: InstitutionalStore,
    reviewerId: string,
    current: RequestRow,
    change: { status: 'APPROVED' | 'REJECTED'; decision_reason: string | null },
    reviewedAt: Date,
  ) {
    const approved = change.status === 'APPROVED';
    const item = await db.certificate_bulk_import_items.update({
      where: { item_id: current.item_id as string },
      data: {
        status: approved
          ? CertificateBulkImportItemStatus.APPROVED
          : CertificateBulkImportItemStatus.REJECTED,
        reviewed_by_id: reviewerId,
        reviewed_at: reviewedAt,
        rejection_reason: approved ? null : change.decision_reason,
      },
      select: { item_id: true, batch_id: true },
    });
    await db.certificate_bulk_import_item_events.create({
      data: {
        batch_id: item.batch_id,
        item_id: item.item_id,
        action: approved ? 'ITEM_APPROVED' : 'ITEM_REJECTED',
        performed_by_id: reviewerId,
        comment: change.decision_reason ?? undefined,
        payload: { institutional_request_id: current.request_id },
      },
    });
    const batchStatus = await this.application.resolveBatchStatus(
      db,
      item.batch_id,
    );
    await db.certificate_bulk_import_batches.update({
      where: { batch_id: item.batch_id },
      data: { status: batchStatus, reviewed_at: reviewedAt },
    });
  }

  private async list(
    where: Prisma.institutional_certificate_requestsWhereInput,
    page: number,
    limit: number,
    options: {
      reviewerId: string | null;
      sort: InstitutionalRequestSort;
      /** Filters without `status`: what the tab counters are computed on. */
      countsWhere?: Prisma.institutional_certificate_requestsWhereInput;
    },
  ) {
    const take = Math.min(Math.max(limit, 1), 50);
    const currentPage = Math.max(page, 1);
    const [rows, total, grouped] = await Promise.all([
      this.prisma.institutional_certificate_requests.findMany({
        where: { ...where, active: true },
        orderBy: {
          created_at: options.sort === 'oldest' ? 'asc' : 'desc',
        },
        skip: (currentPage - 1) * take,
        take,
        include: REQUEST_INCLUDE,
      }),
      this.prisma.institutional_certificate_requests.count({
        where: { ...where, active: true },
      }),
      options.countsWhere
        ? this.prisma.institutional_certificate_requests.groupBy({
            by: ['status'],
            where: { ...options.countsWhere, active: true },
            _count: { _all: true },
          })
        : Promise.resolve(null),
    ]);
    const views = await this.present(rows, {
      reviewerId: options.reviewerId,
      detail: false,
      withBlockers: false,
    });
    return {
      items: views,
      total,
      page: currentPage,
      limit: take,
      ...(grouped
        ? {
            counts: {
              PENDING_REVIEW: groupCount(grouped, 'PENDING_REVIEW'),
              APPROVED: groupCount(grouped, 'APPROVED'),
              REJECTED: groupCount(grouped, 'REJECTED'),
            },
          }
        : {}),
    };
  }

  private async findVisible(
    requestId: string,
    db: Pick<InstitutionalStore, 'institutional_certificate_requests'> = this
      .prisma,
  ): Promise<RequestRow> {
    const request = await db.institutional_certificate_requests.findFirst({
      where: { request_id: requestId, active: true },
      include: REQUEST_INCLUDE,
    });
    if (!request) {
      throw new NotFoundException('CERTIFICATE_IMPORT_REQUEST_NOT_FOUND');
    }
    return request;
  }

  private async assertSuperAdmin(userId: string) {
    const user = await this.prisma.users.findUnique({
      where: { user_id: userId },
      select: {
        users_roles: {
          where: { active: true },
          select: { roles: { select: { role_name: true } } },
        },
      },
    });
    const roles = new Set(
      (user?.users_roles ?? []).map((entry) =>
        entry.roles.role_name.toLowerCase(),
      ),
    );
    if (!roles.has(GlobalRole.SUPER_ADMIN)) {
      throw new ForbiddenException(
        'CERTIFICATE_IMPORT_INSTITUTIONAL_FORBIDDEN',
      );
    }
  }

  private async blockers(completedAt: Date): Promise<string[]> {
    const civilDate = civilDateFromDbDate(completedAt);
    if (!civilDate) return ['CERTIFICATE_IMPORT_DATE_REQUIRED'];
    const instant = utcCivilDate(civilDate);
    const years = await this.prisma.ecclesiastical_years.findMany({
      where: { start_date: { lte: instant }, end_date: { gte: instant } },
      select: { year_id: true, start_date: true, end_date: true, active: true },
    });
    const resolution = classifyCertificateImportYear(civilDate, years);
    if (resolution.status === 'resolved') return [];
    return [resolution.code];
  }

  private async viewOne(
    row: RequestRow,
    reviewerId: string | null,
    withBlockers: boolean,
  ) {
    const [view] = await this.present([row], {
      reviewerId,
      // The extra detail blocks are for the reviewing panel, not the member.
      detail: reviewerId !== null,
      withBlockers,
    });
    return view;
  }

  /**
   * Builds the views of a page of rows with the batched lookups they share:
   * the year each certificate covers, the attempt number (predecessor chain)
   * and, for the detail, the Guia Mayor investiture year and the previous
   * attempt.
   */
  private async present(
    rows: RequestRow[],
    options: {
      reviewerId: string | null;
      detail: boolean;
      withBlockers: boolean;
    },
  ) {
    if (rows.length === 0) return [];
    const [years, attempts] = await Promise.all([
      this.coveringYears(rows),
      this.attemptNumbers(rows),
    ]);
    const views: Array<ReturnType<typeof this.toView>> = [];
    for (const row of rows) {
      const year = row.year ?? years.get(row.request_id) ?? null;
      const base = this.toView(
        row,
        options.withBlockers ? await this.blockers(row.completed_at) : [],
        {
          reviewerId: options.reviewerId,
          year,
          attempt: attempts.get(row.request_id) ?? 1,
        },
      );
      views.push(
        options.detail ? { ...base, ...(await this.detailExtras(row)) } : base,
      );
    }
    return views;
  }

  /** Year covering `completed_at` for rows with no stored year relation. */
  private async coveringYears(rows: RequestRow[]) {
    const result = new Map<string, YearRow>();
    const missing = rows.filter((row) => !row.year);
    if (missing.length === 0) return result;
    const all = await this.prisma.ecclesiastical_years.findMany({
      select: {
        year_id: true,
        start_date: true,
        end_date: true,
        active: true,
      },
    });
    for (const row of missing) {
      const civilDate = civilDateFromDbDate(row.completed_at);
      if (!civilDate) continue;
      const instant = utcCivilDate(civilDate);
      const covering = (all ?? []).filter(
        (year) => year.start_date <= instant && year.end_date >= instant,
      );
      const resolution = classifyCertificateImportYear(civilDate, covering);
      if (resolution.status !== 'resolved') continue;
      const found = covering.find((year) => year.year_id === resolution.yearId);
      if (found) result.set(row.request_id, found);
    }
    return result;
  }

  /** attempt = 1 + length of the predecessor chain. */
  private async attemptNumbers(rows: RequestRow[]) {
    const attempts = new Map<string, number>(
      rows.map((row) => [row.request_id, 1]),
    );
    let frontier = rows
      .filter((row) => row.predecessor_request_id)
      .map((row) => ({
        root: row.request_id,
        next: row.predecessor_request_id as string,
      }));
    for (let depth = 0; depth < 25 && frontier.length > 0; depth += 1) {
      const found =
        (await this.prisma.institutional_certificate_requests.findMany({
          where: {
            request_id: { in: [...new Set(frontier.map((f) => f.next))] },
          },
          select: { request_id: true, predecessor_request_id: true },
        })) ?? [];
      const byId = new Map(found.map((row) => [row.request_id, row]));
      const following: typeof frontier = [];
      for (const link of frontier) {
        const predecessor = byId.get(link.next);
        if (!predecessor) continue;
        attempts.set(link.root, (attempts.get(link.root) ?? 1) + 1);
        if (predecessor.predecessor_request_id) {
          following.push({
            root: link.root,
            next: predecessor.predecessor_request_id,
          });
        }
      }
      frontier = following;
    }
    return attempts;
  }

  private async detailExtras(row: RequestRow) {
    const [investiture, predecessor] = await Promise.all([
      this.prisma.enrollments.findFirst({
        where: {
          user_id: row.user_id,
          investiture_status: 'INVESTIDO',
          classes: { asset_code: GUIDE_MAJOR_ASSET_CODE },
        },
        orderBy: { enrollment_date: 'desc' },
        select: {
          investiture_date: true,
          ecclesiastical_year: { select: { start_date: true, end_date: true } },
        },
      }),
      row.predecessor_request_id
        ? this.prisma.institutional_certificate_requests.findFirst({
            where: { request_id: row.predecessor_request_id },
            include: {
              class: { select: { name: true } },
              file: {
                select: {
                  file_name: true,
                  file_type: true,
                  uploaded_at: true,
                },
              },
              reviewed_by: { select: PERSON_NAME_SELECT },
            },
          })
        : Promise.resolve(null),
    ]);
    return {
      file: row.file
        ? {
            file_id: row.file.file_id,
            file_name: row.file.file_name,
            file_type: row.file.file_type,
            page_count: row.file.page_count ?? null,
            uploaded_at: row.file.uploaded_at?.toISOString() ?? null,
          }
        : null,
      source_page: row.item?.source_page ?? null,
      guide_major: {
        investiture_year: investiture
          ? guideMajorInvestitureYear(investiture)
          : null,
      },
      predecessor: predecessor
        ? {
            request_id: predecessor.request_id,
            completed_at: civilDateFromDbDate(predecessor.completed_at),
            class_name: predecessor.class?.name ?? null,
            decision_reason: predecessor.decision_reason,
            reviewed_at: predecessor.reviewed_at,
            reviewed_by_name: predecessor.reviewed_by
              ? fullName(predecessor.reviewed_by) || null
              : null,
            file_id: predecessor.file_id,
            file_name: predecessor.file?.file_name ?? null,
            file_type: predecessor.file?.file_type ?? null,
            uploaded_at: predecessor.file?.uploaded_at?.toISOString() ?? null,
            batch_id: predecessor.batch_id ?? null,
          }
        : null,
    };
  }

  private toView(
    request: RequestRow,
    approvalBlockers: string[],
    context: {
      reviewerId: string | null;
      year: YearRow | null;
      attempt: number;
    },
  ) {
    const birthday = request.user?.birthday ?? null;
    const sections = request.user?.club_role_assignments?.[0]?.club_sections;
    const localField =
      request.user?.local_fields ?? request.batch?.local_field ?? null;
    const pending = request.status === 'PENDING_REVIEW';
    const selfReview =
      context.reviewerId === null || context.reviewerId === request.user_id;
    const canDecide = pending && !selfReview;
    return {
      request_id: request.request_id,
      user_id: request.user_id,
      class_id: request.class_id,
      asset_code: request.class?.asset_code ?? null,
      class_name: request.class?.name ?? null,
      file_id: request.file_id,
      batch_id: request.batch_id ?? null,
      status: request.status,
      source: request.source ?? 'MANUAL',
      revision: request.revision,
      completed_at: civilDateFromDbDate(request.completed_at),
      ecclesiastical_year_id: request.ecclesiastical_year_id,
      decision_reason: request.decision_reason,
      reviewed_at: request.reviewed_at,
      applicant_name: fullName(request.user),
      approval_blockers: approvalBlockers,
      enrollment_created: false,
      submitted_at: request.created_at ?? null,
      applicant: {
        user_id: request.user_id,
        name: fullName(request.user),
        birthday: civilDateFromDbDate(birthday),
      },
      club: sections?.clubs
        ? {
            club_id: sections.clubs.club_id,
            name: sections.clubs.name,
            club_type_id: sections.club_type_id,
            club_type_name: sections.club_types?.name ?? null,
          }
        : null,
      local_field: localField
        ? {
            local_field_id: localField.local_field_id,
            name: localField.name,
          }
        : null,
      year: context.year
        ? {
            year_id: context.year.year_id,
            name: ecclesiasticalYearName(context.year),
            start_date: civilDateFromDbDate(context.year.start_date),
          }
        : null,
      minimum_age: request.class?.minimum_age ?? null,
      age_at_year_start:
        birthday && context.year
          ? ageAt(birthday, context.year.start_date)
          : null,
      attempt: context.attempt,
      reviewed_by: request.reviewed_by
        ? {
            user_id: request.reviewed_by_id ?? null,
            name: fullName(request.reviewed_by),
          }
        : null,
      can_decide: canDecide,
      cannot_decide_reason: canDecide
        ? null
        : pending
          ? 'SELF_REVIEW'
          : 'DECIDED',
      events: (request.events ?? []).map((event) => ({
        event_id: event.event_id,
        action: event.action,
        comment: event.comment,
        revision: event.revision,
        created_at: event.created_at,
        performed_by_name: event.performed_by
          ? fullName(event.performed_by) || null
          : null,
      })),
    };
  }
}

function groupCount(
  grouped: Array<{ status: string; _count: { _all: number } }>,
  status: string,
): number {
  return grouped.find((row) => row.status === status)?._count._all ?? 0;
}
