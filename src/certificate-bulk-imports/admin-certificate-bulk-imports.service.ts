import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma } from '@prisma/client';
import { CertificateBulkImportApplicationService } from './certificate-bulk-imports-application.service';
import { INSTITUTIONAL_CLASS_ASSET_CODES } from './institutional-class-codes';
import {
  catalogItemInclude,
  toPublicImportFile,
  toPublicImportItem,
  type PublicImportFile,
  type PublicImportItem,
  withOcrState,
} from './certificate-import-response.mapper';
import { CERTIFICATE_OCR_QUEUE } from './ocr/certificate-ocr.queue';
import { resolveOcrState } from './ocr/certificate-ocr-state';
import {
  CertificateImportYearResolver,
  civilDateFromDbDate,
  classifyCertificateImportYear,
} from './certificate-import-year-resolver.service';
import {
  ApproveCertificateImportDto,
  RejectCertificateImportDto,
  type CertificateImportTab,
  type ListCertificateImportsQueryDto,
} from './dto';
import { CertificateImportReviewNotifier } from './certificate-import-review-notifier';
import {
  memberActiveClubNameRelation,
  memberActiveClubTypeRelation,
  resolveMemberClubs,
  type MemberClub,
} from '../common/authorization/member-active-club';
import { sameInstructor } from '../instructors/instructor-view';
import {
  assertReviewerCanAccessLocalField,
  resolveReviewerAccess,
  type ReviewerAccess,
} from '../common/reviewer-scope/reviewer-scope';
import { honorCompletionDate } from '../honors/honor-completion-date';
import { CertificateBulkImportItemStatus } from './certificate-bulk-imports.types';

const REVIEWABLE_ITEM_STATUSES = [
  CertificateBulkImportItemStatus.SUBMITTED,
  CertificateBulkImportItemStatus.RESUBMITTED,
];

const personSelect = {
  user_id: true,
  name: true,
  paternal_last_name: true,
} as const;

@Injectable()
export class AdminCertificateBulkImportsService {
  private readonly logger = new Logger(AdminCertificateBulkImportsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly applicationService: CertificateBulkImportApplicationService,
    private readonly yearResolver: CertificateImportYearResolver,
    @Optional()
    @InjectQueue(CERTIFICATE_OCR_QUEUE)
    private readonly ocrQueue: Pick<Queue, 'getJob'> | null = null,
    @Optional()
    private readonly notifier: CertificateImportReviewNotifier | null = null,
  ) {}

  /**
   * Base de toda pestaña: lote activo ya enviado y dentro del alcance del
   * revisor. El estado del lote no decide la pestaña; la deciden las filas
   * visibles (activas y no institucionales).
   */
  private baseWhere(
    access: ReviewerAccess,
    localFieldId?: number,
  ): Prisma.certificate_bulk_import_batchesWhereInput {
    const scopedFieldId = access.global ? localFieldId : access.localFieldId;
    return {
      active: true,
      submitted_at: { not: null },
      ...(scopedFieldId ? { local_field_id: scopedFieldId } : {}),
    };
  }

  /** Regla de cada pestaña sobre las filas visibles. */
  private tabWhere(
    tab: CertificateImportTab,
  ): Prisma.certificate_bulk_import_batchesWhereInput {
    const visible = this.visibleCommonItemWhere();
    const open = {
      AND: [visible, { status: { in: REVIEWABLE_ITEM_STATUSES } }],
    };
    const rejected = {
      AND: [visible, { status: CertificateBulkImportItemStatus.REJECTED }],
    };
    const approved = {
      AND: [visible, { status: CertificateBulkImportItemStatus.APPROVED }],
    };
    if (tab === 'decide') {
      return { items: { some: open } };
    }
    if (tab === 'member') {
      return {
        AND: [{ items: { none: open } }, { items: { some: rejected } }],
      };
    }
    return {
      AND: [
        { items: { none: open } },
        { items: { none: rejected } },
        { items: { some: approved } },
      ],
    };
  }

  private searchWhere(
    search?: string,
  ): Prisma.certificate_bulk_import_batchesWhereInput | null {
    const words = (search ?? '').split(/\s+/).filter(Boolean);
    if (words.length === 0) return null;
    const contains = (word: string) => ({
      contains: word,
      mode: 'insensitive' as const,
    });
    return {
      AND: words.map((word) => ({
        OR: [
          { user: { name: contains(word) } },
          { user: { paternal_last_name: contains(word) } },
          { user: { maternal_last_name: contains(word) } },
          { user: { email: contains(word) } },
          {
            items: {
              some: {
                AND: [
                  this.visibleCommonItemWhere(),
                  {
                    OR: [
                      { honor: { name: contains(word) } },
                      { class: { name: contains(word) } },
                    ],
                  },
                ],
              },
            },
          },
          {
            user: {
              club_role_assignments: memberActiveClubNameRelation(
                contains(word),
              ),
            },
          },
        ],
      })),
    };
  }

  private clubTypeWhere(
    clubTypeId?: number,
  ): Prisma.certificate_bulk_import_batchesWhereInput | null {
    if (!clubTypeId) return null;
    return {
      user: {
        club_role_assignments: memberActiveClubTypeRelation(clubTypeId),
      },
    };
  }

  private combine(
    ...parts: Array<Prisma.certificate_bulk_import_batchesWhereInput | null>
  ): Prisma.certificate_bulk_import_batchesWhereInput {
    const flat: Prisma.certificate_bulk_import_batchesWhereInput[] = [];
    for (const part of parts) {
      if (!part) continue;
      const keys = Object.keys(part);
      if (keys.length === 1 && Array.isArray(part.AND)) {
        flat.push(...part.AND);
      } else {
        flat.push(part);
      }
    }
    return { AND: flat };
  }

  /**
   * `where` de la pestaña «Por decidir» para un revisor. Lo comparten
   * `countPending`, `oldestPending` y los conteos de la cola de revisión.
   * Lanza 403 cuando el revisor no tiene acceso.
   */
  private async buildPendingBatchesWhere(
    reviewerId: string,
  ): Promise<Prisma.certificate_bulk_import_batchesWhereInput> {
    const access = await this.resolveReviewerAccess(reviewerId);
    return this.combine(this.baseWhere(access), this.tabWhere('decide'));
  }

  /** Lotes por decidir que ve el revisor (pestaña `decide`). */
  async countPending(reviewerId: string): Promise<number> {
    const where = await this.buildPendingBatchesWhere(reviewerId);
    return this.prisma.certificate_bulk_import_batches.count({ where });
  }

  /** Oldest of `countPending`: same `where`, one aggregate. */
  async oldestPending(reviewerId: string): Promise<Date | null> {
    const where = await this.buildPendingBatchesWhere(reviewerId);
    const { _min } =
      await this.prisma.certificate_bulk_import_batches.aggregate({
        where,
        _min: { submitted_at: true },
      });
    return _min.submitted_at;
  }

  async list(reviewerId: string, query: ListCertificateImportsQueryDto = {}) {
    const access = await this.resolveReviewerAccess(reviewerId);
    const page = Math.max(query.page ?? 1, 1);
    const limit = Math.min(Math.max(query.limit ?? 20, 1), 100);
    const tab = query.tab ?? 'decide';

    const scoped = this.combine(
      this.baseWhere(access, query.local_field_id),
      this.searchWhere(query.search),
      this.clubTypeWhere(query.club_type_id),
    );
    const tabbed = (name: CertificateImportTab) =>
      this.combine(scoped, this.tabWhere(name));
    const decideWhere = tabbed('decide');
    const where = tabbed(tab);

    const [
      rows,
      total,
      decide,
      member,
      done,
      openItems,
      oldest,
      localField,
      fields,
    ] = await Promise.all([
      this.prisma.certificate_bulk_import_batches.findMany({
        where,
        select: this.summarySelect(),
        orderBy:
          tab === 'decide'
            ? [{ submitted_at: 'asc' }]
            : [{ reviewed_at: { sort: 'desc', nulls: 'last' } }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.certificate_bulk_import_batches.count({ where }),
      this.prisma.certificate_bulk_import_batches.count({ where: decideWhere }),
      this.prisma.certificate_bulk_import_batches.count({
        where: tabbed('member'),
      }),
      this.prisma.certificate_bulk_import_batches.count({
        where: tabbed('done'),
      }),
      this.prisma.certificate_bulk_import_items.count({
        where: {
          AND: [
            this.visibleCommonItemWhere(),
            { status: { in: REVIEWABLE_ITEM_STATUSES } },
          ],
          batch: decideWhere,
        },
      }),
      this.prisma.certificate_bulk_import_batches.aggregate({
        where: decideWhere,
        _min: { submitted_at: true },
      }),
      access.global || !access.localFieldId
        ? Promise.resolve(null)
        : this.prisma.local_fields.findUnique({
            where: { local_field_id: access.localFieldId },
            select: { local_field_id: true, name: true },
          }),
      access.global
        ? this.prisma.local_fields.findMany({
            where: { active: true },
            select: { local_field_id: true, name: true },
            orderBy: { name: 'asc' },
          })
        : Promise.resolve(null),
    ]);

    const clubs = await resolveMemberClubs(
      this.prisma,
      rows.map((row) => row.user.user_id),
    );

    return {
      items: rows.map((row) => this.toSummary(row, clubs)),
      meta: {
        page,
        limit,
        total,
        counts: { decide, member, done },
        open_items: openItems,
        oldest_submitted_at: oldest._min.submitted_at,
        scope: { global: access.global, local_field: localField },
        ...(fields ? { fields } : {}),
      },
    };
  }

  private summarySelect() {
    return {
      batch_id: true,
      submitted_at: true,
      reviewed_at: true,
      local_field: { select: { local_field_id: true, name: true } },
      user: {
        select: {
          user_id: true,
          name: true,
          paternal_last_name: true,
          maternal_last_name: true,
          email: true,
        },
      },
      items: {
        where: this.visibleCommonItemWhere(),
        orderBy: { created_at: 'asc' as const },
        select: {
          item_id: true,
          item_type: true,
          status: true,
          honor: {
            select: { honor_id: true, name: true, honor_image: true },
          },
          class: {
            select: { class_id: true, name: true, asset_code: true },
          },
        },
      },
      _count: {
        select: {
          files: {
            where: {
              active: true,
              jurisdiction: { not: 'INSTITUTIONAL' as const },
            },
          },
        },
      },
    };
  }

  private toSummary<
    R extends {
      user: { user_id: string };
      items: Array<{ status: string }>;
      _count: { files: number };
    },
  >(row: R, clubs: Map<string, MemberClub>) {
    const typed = row;
    const count = (...statuses: string[]) =>
      typed.items.filter((item) => statuses.includes(item.status)).length;
    const { _count, ...rest } = typed;
    return {
      ...rest,
      member_club: clubs.get(typed.user.user_id) ?? null,
      item_counts: {
        total: typed.items.length,
        open: count(
          CertificateBulkImportItemStatus.SUBMITTED,
          CertificateBulkImportItemStatus.RESUBMITTED,
        ),
        resubmitted: count(CertificateBulkImportItemStatus.RESUBMITTED),
        approved: count(CertificateBulkImportItemStatus.APPROVED),
        rejected: count(CertificateBulkImportItemStatus.REJECTED),
      },
      file_count: _count.files,
    };
  }

  async getDetail(reviewerId: string, batchId: string) {
    const access = await this.resolveReviewerAccess(reviewerId);
    const found = await this.findBatch(batchId);
    this.assertCanAccessBatch(access, found.local_field_id);
    const institutionalItemCount = (found.items ?? []).filter((item) =>
      INSTITUTIONAL_CLASS_ASSET_CODES.has(item.class?.asset_code ?? ''),
    ).length;
    const batch = this.presentForReviewer(found);
    if ((batch.items ?? []).length === 0 && (batch.files ?? []).length === 0) {
      throw new NotFoundException('CERTIFICATE_IMPORT_BATCH_NOT_FOUND');
    }
    const items = batch.items ?? [];
    const blockers = await this.yearResolver.blockersForItems(items);
    const conflicts = await this.instructorConflicts(found.user_id, found);
    const memberClub =
      (await resolveMemberClubs(this.prisma, [found.user_id])).get(
        found.user_id,
      ) ?? null;
    // Solo el detalle resuelve ocr_state; la lista no consulta Redis por lote.
    const ocrState = await resolveOcrState(
      this.ocrQueue,
      batchId,
      batch.events,
      this.logger,
    );
    const events = batch.events ?? [];
    return this.attachOperationalReconciliation(
      withOcrState(
        {
          ...batch,
          member_club: memberClub,
          institutional_item_count: institutionalItemCount,
          events: events.map((event) => ({
            ...event,
            performed_by: this.toPerson(event.performed_by),
          })),
          items: items.map((item) => ({
            ...item,
            reviewed_by: this.toPerson(item.reviewed_by),
            approval_blockers: blockers.get(item.item_id) ?? [],
            instructor_conflict: conflicts.has(item.item_id),
            ...this.decisionHistory(item.item_id, events),
          })),
        },
        ocrState,
      ),
    );
  }

  private toPerson(
    user:
      | {
          user_id: string;
          name?: string | null;
          paternal_last_name?: string | null;
        }
      | null
      | undefined,
  ): { user_id: string; name: string } | null {
    if (!user) return null;
    return {
      user_id: user.user_id,
      name: [user.name, user.paternal_last_name].filter(Boolean).join(' '),
    };
  }

  /** `approval_comment` y `last_correction` de una fila, desde sus eventos. */
  private decisionHistory(
    itemId: string,
    events: Array<{
      item_id?: string | null;
      action: string;
      comment?: string | null;
      payload: Prisma.JsonValue;
      created_at: Date;
    }>,
  ) {
    const own = events.filter((event) => event.item_id === itemId);
    const latest = (action: string) =>
      [...own].reverse().find((event) => event.action === action);
    const resubmitted = latest('ITEM_RESUBMITTED');
    let lastCorrection: {
      at: Date;
      changed_fields: string[];
      previous: Record<string, unknown> | null;
      previous_reason: string | null;
    } | null = null;
    if (resubmitted) {
      const payload = resubmitted.payload as {
        changed_fields?: string[];
        previous?: Record<string, unknown>;
      } | null;
      const rejection = [...own]
        .reverse()
        .find(
          (event) =>
            event.action === 'ITEM_REJECTED' &&
            event.created_at <= resubmitted.created_at,
        );
      lastCorrection = {
        at: resubmitted.created_at,
        changed_fields: payload?.changed_fields ?? [],
        previous: payload?.previous ?? null,
        previous_reason: rejection?.comment ?? null,
      };
    }
    return {
      approval_comment: latest('ITEM_APPROVED')?.comment ?? null,
      last_correction: lastCorrection,
    };
  }

  /**
   * D7. Ids de filas HONOR cuyo instructor choca con el ya aprobado.
   * - Aprobadas: sale del `ITEM_APPROVED` (la decisión ya se tomó).
   * - Por decidir: se compara con la fila APPROVED de `users_honors` del mismo
   *   usuario y especialidad, con la misma fecha (con otra fecha la aprobación
   *   falla por FINAL_DATE_CONFLICT y no hay nada que conservar).
   */
  private async instructorConflicts(
    ownerUserId: string,
    batch: {
      items: Array<{
        item_id: string;
        item_type: string;
        status: string;
        honor_id: number | null;
        completed_at: Date | null;
        instructor_user_id: string | null;
        instructor_name: string | null;
      }>;
      events: Array<{
        item_id: string | null;
        action: string;
        payload: Prisma.JsonValue;
      }>;
    },
  ): Promise<Set<string>> {
    const conflicts = new Set<string>();
    for (const event of batch.events ?? []) {
      const payload = event.payload as { instructor_conflict?: boolean } | null;
      if (
        event.item_id &&
        event.action === 'ITEM_APPROVED' &&
        payload?.instructor_conflict === true
      ) {
        conflicts.add(event.item_id);
      }
    }
    const pending = (batch.items ?? []).filter(
      (item) =>
        REVIEWABLE_ITEM_STATUSES.includes(
          item.status as CertificateBulkImportItemStatus,
        ) &&
        item.item_type === 'HONOR' &&
        item.honor_id &&
        (item.instructor_user_id || item.instructor_name),
    );
    if (pending.length === 0) return conflicts;
    const approved = await this.prisma.users_honors.findMany({
      where: {
        user_id: ownerUserId,
        honor_id: { in: pending.map((item) => item.honor_id as number) },
        validation_status: 'APPROVED',
      },
      select: {
        honor_id: true,
        date: true,
        completed_at: true,
        instructor_user_id: true,
        instructor_name: true,
      },
    });
    for (const item of pending) {
      const current = approved.find((row) => row.honor_id === item.honor_id);
      if (
        current &&
        (current.instructor_user_id || current.instructor_name) &&
        civilDateFromDbDate(honorCompletionDate(current)) ===
          civilDateFromDbDate(item.completed_at) &&
        !sameInstructor(current, item)
      ) {
        conflicts.add(item.item_id);
      }
    }
    return conflicts;
  }

  async approveItem(
    reviewerId: string,
    batchId: string,
    itemId: string,
    dto: ApproveCertificateImportDto,
  ) {
    const access = await this.resolveReviewerAccess(reviewerId);
    const batch = await this.findBatch(batchId);
    this.assertCanAccessBatch(access, batch.local_field_id);
    const target = (batch.items ?? []).find((item) => item.item_id === itemId);
    if (
      target &&
      INSTITUTIONAL_CLASS_ASSET_CODES.has(target.class?.asset_code ?? '')
    ) {
      if (!access.superAdmin) {
        throw new NotFoundException('CERTIFICATE_IMPORT_ITEM_NOT_FOUND');
      }
      throw new BadRequestException(
        'CERTIFICATE_IMPORT_INSTITUTIONAL_REVIEW_REQUIRED',
      );
    }
    const approved = await this.applicationService.approveItem(
      reviewerId,
      batch.batch_id,
      itemId,
      dto,
    );
    await this.notifier?.afterDecision(batch.batch_id, 'approved');
    return approved;
  }

  async rejectItem(
    reviewerId: string,
    batchId: string,
    itemId: string,
    dto: RejectCertificateImportDto,
  ) {
    const { item, title } = await this.prisma.$transaction(async (tx) => {
      const access = await this.resolveReviewerAccess(reviewerId);
      const batch = await this.findBatch(batchId, tx);
      this.assertCanAccessBatch(access, batch.local_field_id);

      const existingItem = await tx.certificate_bulk_import_items.findFirst({
        where: {
          item_id: itemId,
          batch_id: batchId,
          active: true,
          status: { in: REVIEWABLE_ITEM_STATUSES },
        },
        select: {
          item_id: true,
          honor: { select: { name: true } },
          class: { select: { name: true, asset_code: true } },
        },
      });

      if (!existingItem) {
        throw new NotFoundException('CERTIFICATE_IMPORT_ITEM_NOT_FOUND');
      }
      if (
        INSTITUTIONAL_CLASS_ASSET_CODES.has(
          existingItem.class?.asset_code ?? '',
        )
      ) {
        if (!access.superAdmin) {
          throw new NotFoundException('CERTIFICATE_IMPORT_ITEM_NOT_FOUND');
        }
        throw new BadRequestException(
          'CERTIFICATE_IMPORT_INSTITUTIONAL_REVIEW_REQUIRED',
        );
      }

      const rejected = await tx.certificate_bulk_import_items.updateMany({
        where: {
          item_id: existingItem.item_id,
          batch_id: batchId,
          active: true,
          status: { in: REVIEWABLE_ITEM_STATUSES },
          applied_entity_id: null,
        },
        data: {
          status: CertificateBulkImportItemStatus.REJECTED,
          rejection_reason: dto.reason,
          reviewed_by_id: reviewerId,
          reviewed_at: new Date(),
        },
      });
      if (rejected.count !== 1) {
        throw new BadRequestException('CERTIFICATE_IMPORT_ITEM_NOT_REVIEWABLE');
      }
      const rejectedItem = {
        item_id: existingItem.item_id,
        status: CertificateBulkImportItemStatus.REJECTED,
        rejection_reason: dto.reason,
      };

      const status = await this.applicationService.resolveBatchStatus(
        tx,
        batchId,
      );
      await tx.certificate_bulk_import_batches.update({
        where: { batch_id: batchId },
        data: { status, reviewed_at: new Date() },
      });

      await this.recordEvent(
        tx,
        batchId,
        itemId,
        'ITEM_REJECTED',
        reviewerId,
        dto.reason,
      );

      return {
        item: rejectedItem,
        title: existingItem.honor?.name ?? existingItem.class?.name ?? '',
      };
    });
    await this.notifier?.afterDecision(batchId, 'rejected', {
      title,
      reason: dto.reason,
    });
    return item;
  }

  private async findBatch(
    batchId: string,
    tx: Pick<
      PrismaService | Prisma.TransactionClient,
      'certificate_bulk_import_batches'
    > = this.prisma,
  ) {
    const batch = await tx.certificate_bulk_import_batches.findFirst({
      where: { batch_id: batchId, active: true },
      include: this.batchInclude(),
    });

    if (!batch) {
      throw new NotFoundException('CERTIFICATE_IMPORT_BATCH_NOT_FOUND');
    }

    return batch;
  }

  private resolveReviewerAccess(reviewerId: string): Promise<ReviewerAccess> {
    return resolveReviewerAccess(this.prisma, reviewerId, {
      reviewerNotFound: () =>
        new ForbiddenException('CERTIFICATE_IMPORT_REVIEWER_NOT_FOUND'),
      scopeRequired: () =>
        new ForbiddenException('CERTIFICATE_IMPORT_REVIEWER_SCOPE_REQUIRED'),
    });
  }

  private assertCanAccessBatch(
    access: ReviewerAccess,
    batchLocalFieldId: number | null,
  ) {
    assertReviewerCanAccessLocalField(
      access,
      batchLocalFieldId,
      () => new ForbiddenException('CERTIFICATE_IMPORT_BATCH_FORBIDDEN'),
    );
  }

  private visibleCommonItemWhere(): Prisma.certificate_bulk_import_itemsWhereInput {
    return {
      active: true,
      OR: [
        { class_id: null },
        {
          class: {
            asset_code: { notIn: [...INSTITUTIONAL_CLASS_ASSET_CODES] },
          },
        },
        { class: { asset_code: null } },
      ],
    };
  }

  private presentForReviewer<
    T extends {
      files?: {
        jurisdiction?: string | null;
        size_bytes?: bigint | null;
        staging_key?: unknown;
        page_count?: number | null;
      }[];
      items?: {
        item_id?: string;
        class?: { asset_code?: string | null } | null;
      }[];
      events?: { item_id?: string | null }[];
    },
  >(
    batch: T,
  ): Omit<T, 'files' | 'items'> & {
    files: Array<PublicImportFile<NonNullable<T['files']>[number]>>;
    items: Array<PublicImportItem<NonNullable<T['items']>[number]>>;
  } {
    const items = (batch.items ?? []).filter(
      (item) =>
        !INSTITUTIONAL_CLASS_ASSET_CODES.has(item.class?.asset_code ?? ''),
    );
    const visibleIds = new Set(
      items
        .map((item) => item.item_id)
        .filter((itemId): itemId is string => Boolean(itemId)),
    );

    return {
      ...batch,
      files: (batch.files ?? [])
        .filter((file) => file.jurisdiction !== 'INSTITUTIONAL')
        .map((file) => toPublicImportFile(file)),
      items: items.map((item) => toPublicImportItem(item)) as unknown as Array<
        PublicImportItem<NonNullable<T['items']>[number]>
      >,
      events: (batch.events ?? []).filter(
        (event) => event.item_id == null || visibleIds.has(event.item_id),
      ),
    };
  }

  private batchInclude() {
    return {
      user: {
        select: {
          user_id: true,
          name: true,
          paternal_last_name: true,
          maternal_last_name: true,
          email: true,
        },
      },
      local_field: { select: { local_field_id: true, name: true } },
      files: { where: { active: true } },
      items: {
        where: { active: true },
        orderBy: { created_at: 'asc' as const },
        // El panel del Campo Local trabaja en español (tabla principal).
        include: {
          ...catalogItemInclude('es'),
          reviewed_by: { select: personSelect },
        },
      },
      events: {
        orderBy: { created_at: 'asc' as const },
        include: { performed_by: { select: personSelect } },
      },
    };
  }

  private async attachOperationalReconciliation<
    T extends {
      user_id?: string;
      user?: { user_id?: string | null } | null;
      items?: Array<{
        item_id?: string;
        item_type?: string | null;
        class_id?: number | null;
        completed_at?: Date | string | null;
        class?: { asset_code?: string | null } | null;
      }>;
    },
  >(batch: T): Promise<T> {
    const items = batch.items ?? [];
    const classItems = items.filter(
      (item) =>
        item.item_type === 'CLASS' &&
        item.class_id &&
        item.completed_at &&
        item.class?.asset_code !== 'GM-01',
    );
    if (classItems.length === 0) {
      return batch;
    }

    const userId = batch.user?.user_id ?? batch.user_id;
    if (!userId) {
      return batch;
    }

    const years = await this.prisma.ecclesiastical_years.findMany({
      select: {
        year_id: true,
        start_date: true,
        end_date: true,
        active: true,
      },
    });
    const enrollments = await this.prisma.enrollments.findMany({
      where: {
        user_id: userId,
        class_id: {
          in: classItems
            .map((item) => item.class_id)
            .filter(
              (classId): classId is number => typeof classId === 'number',
            ),
        },
        record_kind: 'OPERATIONAL',
        investiture_status: { not: 'INVESTIDO' },
        active: true,
      },
      select: {
        enrollment_id: true,
        class_id: true,
        ecclesiastical_year_id: true,
        enrollment_date: true,
        investiture_status: true,
        modified_at: true,
        record_kind: true,
      },
    });

    return {
      ...batch,
      items: items.map((item) => {
        if (
          !classItems.includes(item) ||
          !item.class_id ||
          !item.completed_at
        ) {
          return item;
        }
        const civilDate = civilDateFromDbDate(item.completed_at);
        if (!civilDate) {
          return item;
        }
        let yearId: number;
        try {
          const resolution = classifyCertificateImportYear(civilDate, years);
          if (resolution.status !== 'resolved') {
            return item;
          }
          yearId = resolution.yearId;
        } catch {
          return item;
        }
        const match = enrollments.find(
          (row) =>
            row.class_id === item.class_id &&
            row.ecclesiastical_year_id === yearId,
        );
        if (!match) {
          return item;
        }
        return {
          ...item,
          operational_reconciliation: {
            enrollment_id: match.enrollment_id,
            ecclesiastical_year_id: match.ecclesiastical_year_id,
            enrollment_date: match.enrollment_date,
            investiture_status: match.investiture_status,
            modified_at: match.modified_at.toISOString(),
            record_kind: match.record_kind,
          },
        };
      }),
    };
  }

  private async recordEvent(
    tx: Pick<PrismaService, 'certificate_bulk_import_item_events'>,
    batchId: string,
    itemId: string | null,
    action: string,
    performedById: string,
    comment?: string,
  ) {
    await tx.certificate_bulk_import_item_events.create({
      data: {
        batch_id: batchId,
        item_id: itemId,
        action,
        performed_by_id: performedById,
        comment,
      },
    });
  }
}
