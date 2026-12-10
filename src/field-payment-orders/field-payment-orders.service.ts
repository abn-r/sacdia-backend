import { isUUID } from 'class-validator';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import 'multer';
import {
  AppBadRequestException,
  AppConflictException,
  AppForbiddenException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { localFieldsWhereForActor } from '../common/authorization/actor-territory-scope';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateCamporeePaymentOrderDto,
  CreateInsurancePaymentOrderDto,
  ListPaymentOrdersQueryDto,
  PaymentOrderQueueQueryDto,
  PaymentOrderQueueTab,
} from './dto/field-payment-orders.dto';
import type {
  PaymentOrderQueueClub,
  PaymentOrderQueueCounts,
  PaymentOrderQueueItem,
  PaymentOrderQueueOrigin,
  PaymentOrderQueueViewer,
  PaymentOrderQueueViewerScope,
} from './dto/payment-order-queue.types';
import { FieldPaymentFolioService } from './folio.service';
import { FieldPaymentOrdersFlagService } from './field-payment-orders-flag.service';
import { FieldPaymentOrderProofService } from './field-payment-order-proof.service';
import {
  InsuranceCoverageService,
  formatUserName,
} from './insurance-coverage.service';
import {
  FieldPaymentOrderPdfModel,
  FieldPaymentOrderPdfService,
} from './field-payment-order-pdf.service';
import {
  CAMPOREE_FULFILLMENT_PORT,
  INSURANCE_FULFILLMENT_PORT,
} from './fulfillment/ports';
import type { PreparedOrder, PurposeFulfillment } from './fulfillment/ports';
import type { OrderActor } from './order-actor';
import { assertTransition, dueOrdersWhere, isOrderDue } from './state-machine';
import { escapeLikeWildcards } from '../common/utils/escape-like';

type OrderPurpose = 'INSURANCE' | 'CAMPOREE';

const PURPOSE_LABELS: Record<OrderPurpose, string> = {
  INSURANCE: 'Seguro',
  CAMPOREE: 'Camporee',
};

/** Fulfill writes many rows per beneficiary; Neon RTT blows Prisma's 5s default. */
const APPROVE_TX_TIMEOUT_MS = 15_000;

@Injectable()
export class FieldPaymentOrdersService {
  private readonly logger = new Logger(FieldPaymentOrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly folio: FieldPaymentFolioService,
    private readonly flag: FieldPaymentOrdersFlagService,
    private readonly proofs: FieldPaymentOrderProofService,
    private readonly pdf: FieldPaymentOrderPdfService,
    private readonly coverage: InsuranceCoverageService,
    @Inject(INSURANCE_FULFILLMENT_PORT)
    private readonly insuranceFulfillment: PurposeFulfillment,
    @Inject(CAMPOREE_FULFILLMENT_PORT)
    private readonly camporeeFulfillment: PurposeFulfillment,
  ) {}

  private portFor(purpose: OrderPurpose): PurposeFulfillment {
    return purpose === 'INSURANCE'
      ? this.insuranceFulfillment
      : this.camporeeFulfillment;
  }

  /** Structured lifecycle events for dashboards/log-based counters. */
  private logEvent(event: string, payload: Record<string, unknown>) {
    this.logger.log(
      JSON.stringify({ event: `field_payment_order.${event}`, ...payload }),
    );
  }

  // ── Create ────────────────────────────────────────────────────────────────

  async createInsuranceOrder(
    dto: CreateInsurancePaymentOrderDto,
    actor: OrderActor,
    idempotencyKey?: string,
  ) {
    return this.create('INSURANCE', dto, actor, idempotencyKey);
  }

  async createCamporeeOrder(
    camporeeId: number,
    dto: CreateCamporeePaymentOrderDto,
    actor: OrderActor,
    idempotencyKey?: string,
  ) {
    return this.create(
      'CAMPOREE',
      { ...dto, camporee_id: camporeeId, camporee_type: 'local' },
      actor,
      idempotencyKey,
    );
  }

  /**
   * v1.1 opción A: el Campo Local sigue cobrando; la orden referencia un
   * camporee de unión y el traslado del dinero LF → Unión es físico, fuera
   * del sistema.
   */
  async createUnionCamporeeOrder(
    unionCamporeeId: number,
    dto: CreateCamporeePaymentOrderDto,
    actor: OrderActor,
    idempotencyKey?: string,
  ) {
    return this.create(
      'CAMPOREE',
      { ...dto, camporee_id: unionCamporeeId, camporee_type: 'union' },
      actor,
      idempotencyKey,
    );
  }

  private async create(
    purpose: OrderPurpose,
    dto: unknown,
    actor: OrderActor,
    idempotencyKey?: string,
  ) {
    if (idempotencyKey && !isUUID(idempotencyKey)) {
      // `idempotency_key` is a uuid column: reject instead of a Prisma 500.
      throw new AppBadRequestException(ErrorCode.VALIDATION_FAILED, {
        reason: 'idempotency_key_not_uuid',
      });
    }
    if (idempotencyKey) {
      const existing = await this.prisma.field_payment_orders.findFirst({
        where: { issued_by_id: actor.userId, idempotency_key: idempotencyKey },
        include: { lines: true },
      });
      if (existing) {
        return existing;
      }
    }

    const prepared: PreparedOrder = await this.portFor(purpose).prepareOrder(
      dto,
      actor,
    );

    // Insurance orders are the only insurance path (legacy retired): they no
    // longer depend on `field_payment_orders_v1`. Camporee keeps the flag.
    if (
      purpose === 'CAMPOREE' &&
      !(await this.flag.isEnabledForLocalField(prepared.local_field_id))
    ) {
      throw new AppForbiddenException(
        ErrorCode.FIELD_PAYMENT_ORDER_FLAG_DISABLED,
      );
    }
    if (prepared.beneficiary_user_ids.length === 0) {
      throw new AppBadRequestException(
        ErrorCode.FIELD_PAYMENT_ORDER_BENEFICIARIES_REQUIRED,
      );
    }
    if (prepared.unit_cost_centavos <= 0) {
      throw new AppBadRequestException(
        ErrorCode.FIELD_PAYMENT_ORDER_COST_NOT_CONFIGURED,
      );
    }

    const expiryDays = await this.flag.getExpiryDays();
    const expiresAt = new Date(Date.now() + expiryDays * 24 * 60 * 60 * 1000);
    const totalCentavos =
      prepared.unit_cost_centavos * prepared.beneficiary_user_ids.length;

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const { folio, folio_reference } = await this.folio.allocate(
          tx,
          prepared.local_field_id,
        );
        // Free beneficiaries held by lapsed orders (ISSUED / PROOF_REJECTED
        // past expires_at) so the partial unique index does not reject them.
        await this.releaseDueOrdersForBeneficiaries(
          tx,
          purpose,
          prepared.purpose_ref_id,
          prepared.beneficiary_user_ids,
        );
        return tx.field_payment_orders.create({
          data: {
            purpose,
            local_field_id: prepared.local_field_id,
            club_id: prepared.club_id,
            club_section_id: prepared.club_section_id,
            folio,
            folio_reference,
            insurance_cycle_config_id:
              purpose === 'INSURANCE'
                ? (prepared.insurance_cycle_config_id ?? null)
                : null,
            local_camporee_id:
              purpose === 'CAMPOREE' && prepared.camporee_scope !== 'union'
                ? prepared.purpose_ref_id
                : null,
            union_camporee_id:
              purpose === 'CAMPOREE' && prepared.camporee_scope === 'union'
                ? prepared.purpose_ref_id
                : null,
            currency: prepared.currency,
            unit_cost_centavos: prepared.unit_cost_centavos,
            total_centavos: totalCentavos,
            expires_at: expiresAt,
            issued_by_id: actor.userId,
            idempotency_key: idempotencyKey ?? null,
            lines: {
              create: prepared.beneficiary_user_ids.map((userId, index) => ({
                sequence: index + 1,
                beneficiary_user_id: userId,
                unit_cost_centavos: prepared.unit_cost_centavos,
                purpose,
                purpose_ref_id: prepared.purpose_ref_id,
              })),
            },
          },
          include: { lines: true },
        });
      });
      this.logEvent('issued', {
        order_id: created.field_payment_order_id,
        purpose,
        local_field_id: created.local_field_id,
        beneficiaries: prepared.beneficiary_user_ids.length,
        total_centavos: totalCentavos,
      });
      return created;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new AppConflictException(
          ErrorCode.FIELD_PAYMENT_ORDER_DUPLICATE_BENEFICIARY,
        );
      }
      throw error;
    }
  }

  // ── Issuer context (app) ──────────────────────────────────────────────────

  /**
   * Feature availability + applicable insurance cycles for the actor's active
   * section, so mobile clients can decide between the order flow and legacy
   * paths without extra round-trips.
   */
  async getIssuerContext(actor: OrderActor) {
    const section = actor.activeSection;
    if (!section) {
      throw new AppForbiddenException(ErrorCode.FIELD_PAYMENT_ORDER_FORBIDDEN);
    }

    const sectionRow = await this.prisma.club_sections.findUnique({
      where: { club_section_id: section.club_section_id },
      select: {
        club_type_id: true,
        clubs: { select: { local_field_id: true } },
      },
    });
    const localFieldId = sectionRow?.clubs?.local_field_id;
    if (!sectionRow || typeof localFieldId !== 'number') {
      throw new AppForbiddenException(ErrorCode.FIELD_PAYMENT_ORDER_FORBIDDEN);
    }

    const enabled = await this.flag.isEnabledForLocalField(localFieldId);
    // Insurance cycles are offered regardless of the flag (flag gates camporee).
    const insuranceCycles = await this.prisma.insurance_cycle_configs.findMany({
      where: {
        local_field_id: localFieldId,
        club_type_id: sectionRow.club_type_id,
        active: true,
        product: { active: true },
      },
      include: { product: true, ecclesiastical_year: true },
      orderBy: { ecclesiastical_year_id: 'desc' },
    });

    return {
      enabled,
      local_field_id: localFieldId,
      club_section_id: section.club_section_id,
      insurance_cycles: insuranceCycles,
    };
  }

  // ── Read ──────────────────────────────────────────────────────────────────

  async list(query: ListPaymentOrdersQueryDto, actor: OrderActor) {
    const scope = this.buildScopeWhere(actor);
    await this.expireDueOrders(scope);

    const orders = await this.prisma.field_payment_orders.findMany({
      where: {
        ...scope,
        ...(query.purpose ? { purpose: query.purpose } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(query.camporee_id ? { local_camporee_id: query.camporee_id } : {}),
        ...(query.union_camporee_id
          ? { union_camporee_id: query.union_camporee_id }
          : {}),
      },
      include: { lines: true },
      orderBy: { created_at: 'desc' },
    });
    return this.withBeneficiaryNames(orders);
  }

  async get(orderId: string, actor: OrderActor) {
    const order = await this.findOrder(orderId, {
      lines: true,
      proofs: { orderBy: { created_at: 'desc' } },
    });
    await this.assertCanAccess(order, actor);
    return this.expireIfDue(order);
  }

  async getDetail(orderId: string, actor: OrderActor) {
    const order = await this.get(orderId, actor);
    const names = await this.resolveOrderNames(order);
    const [decorated] = await this.withBeneficiaryNames([order]);
    const proofs =
      (
        order as {
          proofs?: Array<
            { status: string; uploaded_by_id: string } & Record<string, unknown>
          >;
        }
      ).proofs ?? [];
    const uploaderIds = [
      ...new Set(proofs.map((proof) => proof.uploaded_by_id)),
    ];
    const uploaders =
      uploaderIds.length === 0
        ? []
        : await this.prisma.users.findMany({
            where: { user_id: { in: uploaderIds } },
            select: {
              user_id: true,
              name: true,
              paternal_last_name: true,
              maternal_last_name: true,
            },
          });
    const uploaderName = new Map(
      uploaders.map((user) => [user.user_id, formatUserName(user)] as const),
    );
    // `proofs` come newest first: the current proof is the latest SUBMITTED.
    const currentProof = proofs.find((proof) => proof.status === 'SUBMITTED');
    return {
      ...decorated,
      proofs: proofs.map((proof) => ({
        ...proof,
        uploaded_by_name: uploaderName.get(proof.uploaded_by_id) ?? null,
      })),
      club_name: names.club_name,
      section_name: names.section_name,
      camporee_name: names.camporee_name,
      local_field_name: names.local_field_name,
      viewer: {
        can_review: actor.canReview,
        can_approve: this.canApproveOrder(order, currentProof, actor),
      },
    };
  }

  async getDocument(orderId: string, actor: OrderActor) {
    const order = await this.get(orderId, actor);
    const model = await this.buildPdfModel(order);
    const buffer = await this.pdf.render(model);
    return { buffer, folio_reference: order.folio_reference };
  }

  async getProofDownload(orderId: string, actor: OrderActor) {
    const order = await this.findOrder(orderId);
    await this.assertCanAccess(order, actor);
    return this.proofs.getSignedDownload(orderId);
  }

  // ── Panel queue (territorial read) ────────────────────────────────────────

  /**
   * Read scope of `/queue`. Decision order (first match wins):
   *  1. `globalAccess` (super-admin without local field) -> everything.
   *  2. `canReview` with a local field -> that local field. A reviewer who
   *     also has a territory (admin with union AND local field) stays a
   *     reviewer of its own field.
   *  3. territorial reader (`actor.territory` is division / union /
   *     local_field) -> `local_field_id IN` the local fields of that
   *     territory. This wins over the actor's own sections: territory-first,
   *     as in the access table. `GET /payment-orders` is unaffected.
   *  4. `unconfigured` territory -> 403 ADMIN_USER_SCOPE_MISSING.
   *  5. anything else (club roles, `open`) -> `club_section_id IN sectionIds`.
   */
  private async buildReadScopeWhere(
    actor: OrderActor,
  ): Promise<Prisma.field_payment_ordersWhereInput> {
    if (actor.globalAccess) {
      return {};
    }
    if (actor.canReview && typeof actor.localFieldId === 'number') {
      return { local_field_id: actor.localFieldId };
    }
    const territory = actor.territory;
    switch (territory.level) {
      case 'local_field':
        return { local_field_id: territory.localFieldId };
      case 'union':
      case 'division': {
        const fields = await this.prisma.local_fields.findMany({
          where: localFieldsWhereForActor(territory),
          select: { local_field_id: true },
        });
        return {
          local_field_id: { in: fields.map((field) => field.local_field_id) },
        };
      }
      case 'unconfigured':
        throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
      default:
        return { club_section_id: { in: actor.sectionIds } };
    }
  }

  /** Mirrors `buildReadScopeWhere` for the `viewer.scope` of `/queue`. */
  private describeViewerScope(actor: OrderActor): PaymentOrderQueueViewerScope {
    if (actor.globalAccess) {
      return { level: 'all', id: null };
    }
    if (actor.canReview && typeof actor.localFieldId === 'number') {
      return { level: 'local_field', id: actor.localFieldId };
    }
    const territory = actor.territory;
    switch (territory.level) {
      case 'local_field':
        return { level: 'local_field', id: territory.localFieldId };
      case 'union':
        return { level: 'union', id: territory.unionId };
      case 'division':
        return { level: 'division', id: territory.divisionId };
      default:
        return { level: 'sections', id: null };
    }
  }

  /**
   * Panel queue: scoped, filtered, paginated, with tab counts. A fixed number
   * of queries per page (names are resolved per batch, never per order).
   */
  async queue(query: PaymentOrderQueueQueryDto, actor: OrderActor) {
    const scope = await this.buildReadScopeWhere(actor);
    await this.expireDueOrders(scope);

    const tab = query.tab ?? PaymentOrderQueueTab.TO_REVIEW;
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    // Filters narrow the scope (AND), they never widen it.
    const filters: Prisma.field_payment_ordersWhereInput[] = [];
    if (query.purpose) filters.push({ purpose: query.purpose });
    if (query.club_id) filters.push({ club_id: query.club_id });
    if (query.local_field_id) {
      filters.push({ local_field_id: query.local_field_id });
    }
    // Clubs with at least one order in scope, ignoring every filter: one query
    // shared by the club selector (`clubs`) and the name search.
    const scopedClubIds = (
      await this.prisma.field_payment_orders.findMany({
        where: scope,
        distinct: ['club_id'],
        select: { club_id: true },
      })
    ).map((row) => row.club_id);
    const rawSearch = query.search?.trim();
    if (rawSearch) {
      // `contains` maps to ILIKE: escape % and _ so they match literally.
      const search = escapeLikeWildcards(rawSearch);
      // No Prisma relation orders -> clubs, so resolve names in two steps, both
      // bounded by the actor's scope: the clubs that have orders in scope, then
      // the ones among them whose name matches. No arbitrary cap.
      const clubs =
        scopedClubIds.length > 0
          ? await this.prisma.clubs.findMany({
              where: {
                club_id: { in: scopedClubIds },
                name: { contains: search, mode: 'insensitive' },
              },
              select: { club_id: true },
            })
          : [];
      filters.push({
        OR: [
          { folio_reference: { contains: search, mode: 'insensitive' } },
          ...(clubs.length > 0
            ? [{ club_id: { in: clubs.map((club) => club.club_id) } }]
            : []),
        ],
      });
    }
    const base: Prisma.field_payment_ordersWhereInput = {
      AND: [scope, ...filters],
    };

    // Counts ignore `tab` and `status`: one groupBy for everything.
    const grouped = await this.prisma.field_payment_orders.groupBy({
      by: ['status'],
      where: base,
      _count: { _all: true },
    });
    const byStatus = new Map<string, number>(
      grouped.map((group) => [group.status, group._count._all] as const),
    );
    const counts: PaymentOrderQueueCounts = {
      to_review: byStatus.get('PROOF_SUBMITTED') ?? 0,
      awaiting_payment: byStatus.get('ISSUED') ?? 0,
      rejected: byStatus.get('PROOF_REJECTED') ?? 0,
      all: [...byStatus.values()].reduce((sum, value) => sum + value, 0),
    };

    let tabWhere: Prisma.field_payment_ordersWhereInput;
    let total: number;
    let orderBy: Prisma.field_payment_ordersOrderByWithRelationInput[];
    switch (tab) {
      case PaymentOrderQueueTab.TO_REVIEW:
        tabWhere = { status: 'PROOF_SUBMITTED' };
        total = counts.to_review;
        orderBy = [
          { proof_submitted_at: { sort: 'asc', nulls: 'last' } },
          { created_at: 'asc' },
        ];
        break;
      case PaymentOrderQueueTab.AWAITING_PAYMENT:
        tabWhere = { status: 'ISSUED' };
        total = counts.awaiting_payment;
        orderBy = [{ created_at: 'asc' }];
        break;
      case PaymentOrderQueueTab.REJECTED:
        tabWhere = { status: 'PROOF_REJECTED' };
        total = counts.rejected;
        orderBy = [
          { rejected_at: { sort: 'desc', nulls: 'last' } },
          { created_at: 'desc' },
        ];
        break;
      default:
        tabWhere = query.status ? { status: query.status } : {};
        total = query.status ? (byStatus.get(query.status) ?? 0) : counts.all;
        orderBy = [{ created_at: 'desc' }];
    }

    const orders = await this.prisma.field_payment_orders.findMany({
      where: { AND: [base, tabWhere] },
      orderBy,
      skip: (page - 1) * limit,
      take: limit,
      include: { _count: { select: { lines: true } } },
    });

    const data = await this.toQueueItems(orders, actor);
    const clubOptions: PaymentOrderQueueClub[] =
      scopedClubIds.length > 0
        ? await this.prisma.clubs.findMany({
            where: { club_id: { in: scopedClubIds } },
            select: { club_id: true, name: true },
            orderBy: { name: 'asc' },
          })
        : [];
    const viewer: PaymentOrderQueueViewer = {
      access: actor.canReview ? 'review' : 'read',
      can_review: actor.canReview,
      scope: this.describeViewerScope(actor),
    };
    return {
      viewer,
      counts,
      clubs: clubOptions,
      data,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  /** Names and proof facts for a whole page: a fixed set of batch queries. */
  private async toQueueItems(
    orders: Array<{
      field_payment_order_id: string;
      folio_reference: string;
      purpose: OrderPurpose;
      status: PaymentOrderQueueItem['status'];
      club_id: number;
      club_section_id: number;
      local_field_id: number;
      insurance_cycle_config_id: number | null;
      local_camporee_id: number | null;
      union_camporee_id: number | null;
      total_centavos: number;
      currency: string;
      created_at: Date;
      expires_at: Date;
      proof_submitted_at: Date | null;
      rejected_at: Date | null;
      _count: { lines: number };
    }>,
    actor: OrderActor,
  ): Promise<PaymentOrderQueueItem[]> {
    if (orders.length === 0) {
      return [];
    }
    const uniq = (values: Array<number | null>) => [
      ...new Set(values.filter((value): value is number => value !== null)),
    ];
    const orderIds = orders.map((order) => order.field_payment_order_id);
    const submittedIds = actor.canReview
      ? orders
          .filter((order) => order.status === 'PROOF_SUBMITTED')
          .map((order) => order.field_payment_order_id)
      : [];
    const clubIds = uniq(orders.map((order) => order.club_id));
    const sectionIds = uniq(orders.map((order) => order.club_section_id));
    const fieldIds = uniq(orders.map((order) => order.local_field_id));
    const localCamporeeIds = uniq(
      orders.map((order) => order.local_camporee_id),
    );
    const unionCamporeeIds = uniq(
      orders.map((order) => order.union_camporee_id),
    );
    const cycleIds = uniq(
      orders.map((order) => order.insurance_cycle_config_id),
    );

    const [
      clubs,
      sections,
      fields,
      localCamporees,
      unionCamporees,
      cycles,
      rejectedProofs,
      submittedProofs,
    ] = await Promise.all([
      this.prisma.clubs.findMany({
        where: { club_id: { in: clubIds } },
        select: { club_id: true, name: true },
      }),
      this.prisma.club_sections.findMany({
        where: { club_section_id: { in: sectionIds } },
        select: {
          club_section_id: true,
          club_types: { select: { name: true } },
        },
      }),
      this.prisma.local_fields.findMany({
        where: { local_field_id: { in: fieldIds } },
        select: { local_field_id: true, name: true },
      }),
      localCamporeeIds.length === 0
        ? Promise.resolve([])
        : this.prisma.local_camporees.findMany({
            where: { local_camporee_id: { in: localCamporeeIds } },
            select: { local_camporee_id: true, name: true },
          }),
      unionCamporeeIds.length === 0
        ? Promise.resolve([])
        : this.prisma.union_camporees.findMany({
            where: { union_camporee_id: { in: unionCamporeeIds } },
            select: { union_camporee_id: true, name: true },
          }),
      cycleIds.length === 0
        ? Promise.resolve([])
        : this.prisma.insurance_cycle_configs.findMany({
            where: { insurance_cycle_config_id: { in: cycleIds } },
            select: {
              insurance_cycle_config_id: true,
              product: { select: { name: true } },
            },
          }),
      // Latest rejected proof per order (DISTINCT ON order, newest first).
      this.prisma.field_payment_order_proofs.findMany({
        where: {
          field_payment_order_id: { in: orderIds },
          status: 'REJECTED',
        },
        orderBy: [
          { field_payment_order_id: 'asc' },
          { reviewed_at: { sort: 'desc', nulls: 'last' } },
          { created_at: 'desc' },
        ],
        distinct: ['field_payment_order_id'],
        select: {
          field_payment_order_id: true,
          reject_reason: true,
          reviewed_at: true,
        },
      }),
      submittedIds.length === 0
        ? Promise.resolve([])
        : this.prisma.field_payment_order_proofs.findMany({
            where: {
              field_payment_order_id: { in: submittedIds },
              status: 'SUBMITTED',
            },
            orderBy: [
              { field_payment_order_id: 'asc' },
              { created_at: 'desc' },
            ],
            distinct: ['field_payment_order_id'],
            select: { field_payment_order_id: true, uploaded_by_id: true },
          }),
    ]);

    const clubName = new Map(
      clubs.map((row) => [row.club_id, row.name] as const),
    );
    const sectionType = new Map(
      sections.map(
        (row) => [row.club_section_id, row.club_types?.name] as const,
      ),
    );
    const fieldName = new Map(
      fields.map((row) => [row.local_field_id, row.name] as const),
    );
    const localCamporeeName = new Map(
      localCamporees.map((row) => [row.local_camporee_id, row.name] as const),
    );
    const unionCamporeeName = new Map(
      unionCamporees.map((row) => [row.union_camporee_id, row.name] as const),
    );
    const cycleName = new Map(
      cycles.map(
        (row) => [row.insurance_cycle_config_id, row.product?.name] as const,
      ),
    );
    const rejection = new Map(
      rejectedProofs.map((row) => [row.field_payment_order_id, row] as const),
    );
    const currentProof = new Map(
      submittedProofs.map((row) => [row.field_payment_order_id, row] as const),
    );

    const now = Date.now();
    const iso = (date: Date | null) => (date ? date.toISOString() : null);

    return orders.map((order) => {
      let origin: PaymentOrderQueueOrigin = null;
      if (order.purpose === 'INSURANCE' && order.insurance_cycle_config_id) {
        origin = {
          kind: 'insurance_cycle',
          id: order.insurance_cycle_config_id,
          name:
            cycleName.get(order.insurance_cycle_config_id) ??
            'Seguro institucional',
        };
      } else if (order.local_camporee_id) {
        origin = {
          kind: 'local_camporee',
          id: order.local_camporee_id,
          name: localCamporeeName.get(order.local_camporee_id) ?? 'Camporee',
        };
      } else if (order.union_camporee_id) {
        origin = {
          kind: 'union_camporee',
          id: order.union_camporee_id,
          name:
            unionCamporeeName.get(order.union_camporee_id) ??
            'Camporee de unión',
        };
      }

      const rejectedProof = rejection.get(order.field_payment_order_id);
      const rejectedAt =
        order.rejected_at ?? rejectedProof?.reviewed_at ?? null;
      const waitingSince =
        order.status === 'PROOF_SUBMITTED'
          ? (order.proof_submitted_at ?? order.created_at)
          : order.status === 'PROOF_REJECTED'
            ? (order.rejected_at ?? order.created_at)
            : order.created_at;

      return {
        field_payment_order_id: order.field_payment_order_id,
        folio_reference: order.folio_reference,
        purpose: order.purpose,
        status: order.status,
        club: {
          club_id: order.club_id,
          name: clubName.get(order.club_id) ?? `Club ${order.club_id}`,
        },
        section: {
          club_section_id: order.club_section_id,
          club_type_name:
            sectionType.get(order.club_section_id) ??
            `Sección ${order.club_section_id}`,
        },
        local_field: {
          local_field_id: order.local_field_id,
          name:
            fieldName.get(order.local_field_id) ??
            `Campo Local ${order.local_field_id}`,
        },
        origin,
        beneficiary_count: order._count.lines,
        total_centavos: order.total_centavos,
        currency: order.currency,
        created_at: order.created_at.toISOString(),
        expires_at: order.expires_at.toISOString(),
        proof_submitted_at: iso(order.proof_submitted_at),
        last_rejection:
          rejectedProof || rejectedAt
            ? {
                rejected_at: (rejectedAt ?? order.created_at).toISOString(),
                reason: rejectedProof?.reject_reason ?? null,
              }
            : null,
        rejected_expires_at:
          order.status === 'PROOF_REJECTED'
            ? order.expires_at.toISOString()
            : null,
        waiting_since: waitingSince.toISOString(),
        waiting_days: Math.max(
          0,
          Math.floor((now - waitingSince.getTime()) / 86_400_000),
        ),
        viewer_can_approve: this.canApproveOrder(
          order,
          currentProof.get(order.field_payment_order_id),
          actor,
        ),
      };
    });
  }

  // ── Mutations (director) ──────────────────────────────────────────────────

  async uploadProof(
    orderId: string,
    file: Express.Multer.File,
    actor: OrderActor,
  ) {
    const found = await this.findOrder(orderId);
    this.assertSectionScope(found, actor);
    const order = await this.expireIfDue(found);
    if (order.status === 'EXPIRED') {
      throw new AppBadRequestException(ErrorCode.FIELD_PAYMENT_ORDER_EXPIRED);
    }
    const result = await this.proofs.upload(
      {
        field_payment_order_id: order.field_payment_order_id,
        local_field_id: order.local_field_id,
        status: order.status,
      },
      file,
      { userId: actor.userId },
    );
    this.logEvent('proof_submitted', {
      order_id: order.field_payment_order_id,
      local_field_id: order.local_field_id,
    });
    return result;
  }

  async cancel(orderId: string, actor: OrderActor) {
    const found = await this.findOrder(orderId);
    this.assertSectionScope(found, actor);
    const order = await this.expireIfDue(found);
    assertTransition(order.status, 'CANCELLED');

    return this.prisma
      .$transaction(async (tx) => {
        const updated = await tx.field_payment_orders.update({
          where: { field_payment_order_id: orderId },
          data: {
            status: 'CANCELLED',
            cancelled_by_id: actor.userId,
            cancelled_at: new Date(),
          },
        });
        await tx.field_payment_order_lines.updateMany({
          where: { field_payment_order_id: orderId },
          data: { active_guard: false },
        });
        return updated;
      })
      .then((updated) => {
        this.logEvent('cancelled', {
          order_id: orderId,
          local_field_id: updated.local_field_id,
        });
        return updated;
      });
  }

  // ── Review (Campo Local) ─────────────────────────────────────────────────

  async reviewQueue(query: ListPaymentOrdersQueryDto, actor: OrderActor) {
    this.requireReviewer(actor);
    const scope = this.reviewScopeWhere(actor);
    await this.expireDueOrders(scope);

    const orders = await this.prisma.field_payment_orders.findMany({
      where: {
        ...scope,
        status: 'PROOF_SUBMITTED',
        ...(query.purpose ? { purpose: query.purpose } : {}),
        ...(query.camporee_id ? { local_camporee_id: query.camporee_id } : {}),
        ...(query.union_camporee_id
          ? { union_camporee_id: query.union_camporee_id }
          : {}),
      },
      include: { lines: true, proofs: { orderBy: { created_at: 'desc' } } },
      orderBy: { created_at: 'asc' },
    });
    return this.withBeneficiaryNames(orders);
  }

  async approve(orderId: string, actor: OrderActor) {
    this.requireReviewer(actor);
    const order = await this.findOrder(orderId, { lines: true });
    this.assertReviewerScope(order, actor);
    assertTransition(order.status, 'APPROVED');

    const proof = await this.prisma.field_payment_order_proofs.findFirst({
      where: { field_payment_order_id: orderId, status: 'SUBMITTED' },
      orderBy: { created_at: 'desc' },
    });
    if (!proof) {
      throw new AppNotFoundException(
        ErrorCode.FIELD_PAYMENT_ORDER_PROOF_NOT_FOUND,
      );
    }
    if (this.isOwnProof(proof, actor)) {
      throw new AppForbiddenException(
        ErrorCode.FIELD_PAYMENT_ORDER_MAKER_CHECKER,
      );
    }

    const port = this.portFor(order.purpose);
    const now = new Date();
    let fulfillStarted = false;

    return this.prisma
      .$transaction(
        async (tx) => {
          // Re-read inside TX to serialize concurrent approvals on the same order.
          const fresh = await tx.field_payment_orders.update({
            where: {
              field_payment_order_id: orderId,
              status: 'PROOF_SUBMITTED',
            },
            data: {
              status: 'APPROVED',
              approved_by_id: actor.userId,
              approved_at: now,
            },
            include: { lines: { orderBy: { sequence: 'asc' } } },
          });

          fulfillStarted = true;
          await port.fulfill(tx, fresh, actor);

          await tx.field_payment_order_proofs.update({
            where: {
              field_payment_order_proof_id: proof.field_payment_order_proof_id,
            },
            data: {
              status: 'APPROVED',
              reviewed_by_id: actor.userId,
              reviewed_at: now,
            },
          });
          return fresh;
        },
        { timeout: APPROVE_TX_TIMEOUT_MS },
      )
      .then((fresh) => {
        this.logEvent('approved', {
          order_id: orderId,
          purpose: order.purpose,
          local_field_id: order.local_field_id,
          // Latencia de revisión: comprobante enviado → aprobación.
          approve_latency_ms: now.getTime() - proof.created_at.getTime(),
        });
        return fresh;
      })
      .catch((error) => {
        if (fulfillStarted) {
          this.logEvent('fulfill_fail', {
            order_id: orderId,
            purpose: order.purpose,
            local_field_id: order.local_field_id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2025'
        ) {
          // Lost the race: someone else transitioned the order first.
          throw new AppConflictException(
            ErrorCode.FIELD_PAYMENT_ORDER_INVALID_TRANSITION,
          );
        }
        throw error;
      });
  }

  async reject(orderId: string, reason: string, actor: OrderActor) {
    this.requireReviewer(actor);
    if (!reason?.trim()) {
      throw new AppBadRequestException(
        ErrorCode.FIELD_PAYMENT_ORDER_REJECT_REASON_REQUIRED,
      );
    }
    const order = await this.findOrder(orderId);
    this.assertReviewerScope(order, actor);
    assertTransition(order.status, 'PROOF_REJECTED');

    const proof = await this.prisma.field_payment_order_proofs.findFirst({
      where: { field_payment_order_id: orderId, status: 'SUBMITTED' },
      orderBy: { created_at: 'desc' },
    });
    if (!proof) {
      throw new AppNotFoundException(
        ErrorCode.FIELD_PAYMENT_ORDER_PROOF_NOT_FOUND,
      );
    }

    const now = new Date();
    const expiryDays = await this.flag.getExpiryDays();
    const expiresAt = new Date(
      now.getTime() + expiryDays * 24 * 60 * 60 * 1000,
    );
    return this.prisma
      .$transaction(async (tx) => {
        await tx.field_payment_order_proofs.update({
          where: {
            field_payment_order_proof_id: proof.field_payment_order_proof_id,
          },
          data: {
            status: 'REJECTED',
            reject_reason: reason.trim(),
            reviewed_by_id: actor.userId,
            reviewed_at: now,
          },
        });
        return tx.field_payment_orders.update({
          where: { field_payment_order_id: orderId },
          data: {
            status: 'PROOF_REJECTED',
            rejected_at: now,
            expires_at: expiresAt,
          },
        });
      })
      .then((updated) => {
        this.logEvent('rejected', {
          order_id: orderId,
          local_field_id: updated.local_field_id,
        });
        return updated;
      });
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private async findOrder(
    orderId: string,
    include?: Prisma.field_payment_ordersInclude,
  ) {
    const order = await this.prisma.field_payment_orders.findUnique({
      where: { field_payment_order_id: orderId },
      ...(include ? { include } : {}),
    });
    if (!order) {
      throw new AppNotFoundException(ErrorCode.FIELD_PAYMENT_ORDER_NOT_FOUND);
    }
    return order;
  }

  private buildScopeWhere(
    actor: OrderActor,
  ): Prisma.field_payment_ordersWhereInput {
    if (actor.globalAccess) {
      return {};
    }
    if (actor.canReview && typeof actor.localFieldId === 'number') {
      return { local_field_id: actor.localFieldId };
    }
    return { club_section_id: { in: actor.sectionIds } };
  }

  private reviewScopeWhere(
    actor: OrderActor,
  ): Prisma.field_payment_ordersWhereInput {
    if (actor.globalAccess) {
      return {};
    }
    return { local_field_id: actor.localFieldId };
  }

  private requireReviewer(actor: OrderActor) {
    if (!actor.canReview) {
      throw new AppForbiddenException(ErrorCode.FIELD_PAYMENT_ORDER_FORBIDDEN);
    }
  }

  private assertReviewerScope(
    order: { local_field_id: number },
    actor: OrderActor,
  ) {
    if (actor.globalAccess) {
      return;
    }
    if (order.local_field_id !== actor.localFieldId) {
      throw new AppForbiddenException(ErrorCode.FIELD_PAYMENT_ORDER_FORBIDDEN);
    }
  }

  private assertSectionScope(
    order: { club_section_id: number },
    actor: OrderActor,
  ) {
    if (actor.globalAccess) {
      return;
    }
    if (!actor.sectionIds.includes(order.club_section_id)) {
      throw new AppForbiddenException(ErrorCode.FIELD_PAYMENT_ORDER_FORBIDDEN);
    }
  }

  /**
   * Detail access: global, own sections, the reviewer's local field, or (read
   * only) a local field inside the actor's territory.
   */
  private async assertCanAccess(
    order: { club_section_id: number; local_field_id: number },
    actor: OrderActor,
  ) {
    if (actor.globalAccess) {
      return;
    }
    if (actor.sectionIds.includes(order.club_section_id)) {
      return;
    }
    if (actor.canReview && order.local_field_id === actor.localFieldId) {
      return;
    }
    if (await this.isInReadTerritory(order.local_field_id, actor)) {
      return;
    }
    throw new AppForbiddenException(ErrorCode.FIELD_PAYMENT_ORDER_FORBIDDEN);
  }

  /** Territorial readers only: reviewers are decided by their own local field. */
  private async isInReadTerritory(
    localFieldId: number,
    actor: OrderActor,
  ): Promise<boolean> {
    if (actor.canReview) {
      return false;
    }
    const territory = actor.territory;
    switch (territory.level) {
      case 'local_field':
        return territory.localFieldId === localFieldId;
      case 'union':
      case 'division': {
        const found = await this.prisma.local_fields.findFirst({
          where: {
            AND: [
              { local_field_id: localFieldId },
              localFieldsWhereForActor(territory),
            ],
          },
          select: { local_field_id: true },
        });
        return found !== null;
      }
      default:
        return false;
    }
  }

  /** Maker-checker: the current proof was uploaded by the caller. */
  private isOwnProof(proof: { uploaded_by_id: string }, actor: OrderActor) {
    return proof.uploaded_by_id === actor.userId;
  }

  /**
   * Same conditions `approve` enforces: PROOF_SUBMITTED, reviewer inside its
   * review scope, current proof not uploaded by the caller.
   */
  private canApproveOrder(
    order: { status: string; local_field_id: number },
    currentProof: { uploaded_by_id: string } | null | undefined,
    actor: OrderActor,
  ): boolean {
    return (
      order.status === 'PROOF_SUBMITTED' &&
      actor.canReview &&
      (actor.globalAccess || order.local_field_id === actor.localFieldId) &&
      !!currentProof &&
      !this.isOwnProof(currentProof, actor)
    );
  }

  /**
   * Lazy expiry for a single loaded order (ISSUED or PROOF_REJECTED past
   * expires_at; PROOF_SUBMITTED never expires).
   */
  private async expireIfDue<
    T extends {
      field_payment_order_id: string;
      status: string;
      expires_at: Date;
    },
  >(order: T): Promise<T> {
    const now = new Date();
    if (!isOrderDue(order, now)) {
      return order;
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.field_payment_orders.updateMany({
        where: {
          field_payment_order_id: order.field_payment_order_id,
          ...dueOrdersWhere(now),
        },
        data: { status: 'EXPIRED', expired_at: now },
      });
      await tx.field_payment_order_lines.updateMany({
        where: { field_payment_order_id: order.field_payment_order_id },
        data: { active_guard: false },
      });
    });
    this.logEvent('expired', { order_id: order.field_payment_order_id });
    return { ...order, status: 'EXPIRED', expired_at: now };
  }

  /** Lazy expiry for scoped listings. */
  private async expireDueOrders(scope: Prisma.field_payment_ordersWhereInput) {
    const now = new Date();
    const due = await this.prisma.field_payment_orders.findMany({
      where: { ...scope, ...dueOrdersWhere(now) },
      select: { field_payment_order_id: true },
    });
    if (due.length === 0) {
      return;
    }
    const ids = due.map((order) => order.field_payment_order_id);
    await this.prisma.$transaction(async (tx) => {
      await tx.field_payment_orders.updateMany({
        where: { field_payment_order_id: { in: ids }, ...dueOrdersWhere(now) },
        data: { status: 'EXPIRED', expired_at: now },
      });
      await tx.field_payment_order_lines.updateMany({
        where: { field_payment_order_id: { in: ids } },
        data: { active_guard: false },
      });
    });
    this.logEvent('expired', { count: ids.length, order_ids: ids });
  }

  /**
   * Expires, inside the caller's transaction, the lapsed orders (ISSUED or
   * PROOF_REJECTED past expires_at) that still hold these beneficiaries for
   * the same purpose reference, and frees their `active_guard`. Idempotent:
   * the status/expires_at filter makes a second pass write nothing.
   */
  private async releaseDueOrdersForBeneficiaries(
    tx: Prisma.TransactionClient,
    purpose: OrderPurpose,
    purposeRefId: number,
    userIds: string[],
  ) {
    if (userIds.length === 0) {
      return;
    }
    const now = new Date();
    const held = await tx.field_payment_order_lines.findMany({
      where: {
        purpose,
        purpose_ref_id: purposeRefId,
        beneficiary_user_id: { in: userIds },
        active_guard: true,
        order: dueOrdersWhere(now),
      },
      select: { field_payment_order_id: true },
    });
    const ids = [...new Set(held.map((line) => line.field_payment_order_id))];
    if (ids.length === 0) {
      return;
    }
    await tx.field_payment_orders.updateMany({
      where: { field_payment_order_id: { in: ids }, ...dueOrdersWhere(now) },
      data: { status: 'EXPIRED', expired_at: now },
    });
    await tx.field_payment_order_lines.updateMany({
      where: { field_payment_order_id: { in: ids } },
      data: { active_guard: false },
    });
    this.logEvent('expired', { count: ids.length, order_ids: ids });
  }

  /**
   * Adds `beneficiary_name` and `is_staff` (non-member role in the order's
   * section) to every line, with two extra queries for the whole page.
   */
  private async withBeneficiaryNames<
    T extends {
      club_section_id: number;
      lines?: Array<{ beneficiary_user_id: string }>;
    },
  >(orders: T[]) {
    const userIds = [
      ...new Set(
        orders.flatMap((order) =>
          (order.lines ?? []).map((line) => line.beneficiary_user_id),
        ),
      ),
    ];
    const [users, staffKeys] = await Promise.all([
      userIds.length === 0
        ? Promise.resolve([])
        : this.prisma.users.findMany({
            where: { user_id: { in: userIds } },
            select: {
              user_id: true,
              name: true,
              paternal_last_name: true,
              maternal_last_name: true,
            },
          }),
      this.coverage.findStaffKeys(
        this.prisma,
        [...new Set(orders.map((order) => order.club_section_id))],
        userIds,
      ),
    ]);
    const nameById = new Map(
      users.map((user) => [user.user_id, formatUserName(user)] as const),
    );
    return orders.map((order) => ({
      ...order,
      lines: (order.lines ?? []).map((line) => ({
        ...line,
        beneficiary_name: nameById.get(line.beneficiary_user_id) ?? '',
        is_staff: staffKeys.has(
          `${order.club_section_id}:${line.beneficiary_user_id}`,
        ),
      })),
    }));
  }

  private async resolveOrderNames(order: {
    purpose: string;
    local_field_id: number;
    club_id: number;
    club_section_id: number;
    insurance_cycle_config_id: number | null;
    local_camporee_id: number | null;
    union_camporee_id: number | null;
  }) {
    const [localField, club, section] = await Promise.all([
      this.prisma.local_fields.findUnique({
        where: { local_field_id: order.local_field_id },
        select: { name: true },
      }),
      this.prisma.clubs.findUnique({
        where: { club_id: order.club_id },
        select: { name: true },
      }),
      this.prisma.club_sections.findUnique({
        where: { club_section_id: order.club_section_id },
        select: { club_types: { select: { name: true } } },
      }),
    ]);

    let concept = '';
    if (order.purpose === 'INSURANCE' && order.insurance_cycle_config_id) {
      const cycle = await this.prisma.insurance_cycle_configs.findUnique({
        where: {
          insurance_cycle_config_id: order.insurance_cycle_config_id,
        },
        select: { product: { select: { name: true } } },
      });
      concept = cycle?.product?.name ?? 'Seguro institucional';
    } else if (order.purpose === 'CAMPOREE' && order.local_camporee_id) {
      const camporee = await this.prisma.local_camporees.findUnique({
        where: { local_camporee_id: order.local_camporee_id },
        select: { name: true },
      });
      concept = camporee?.name ?? 'Camporee';
    } else if (order.purpose === 'CAMPOREE' && order.union_camporee_id) {
      const camporee = await this.prisma.union_camporees.findUnique({
        where: { union_camporee_id: order.union_camporee_id },
        select: { name: true },
      });
      concept = camporee?.name ?? 'Camporee de unión';
    }

    return {
      concept,
      local_field_name:
        localField?.name ?? `Campo Local ${order.local_field_id}`,
      club_name: club?.name ?? `Club ${order.club_id}`,
      section_name:
        section?.club_types?.name ?? `Sección ${order.club_section_id}`,
      camporee_name: order.purpose === 'CAMPOREE' ? concept || null : null,
    };
  }

  private async buildPdfModel(order: {
    field_payment_order_id: string;
    status: string;
    purpose: string;
    local_field_id: number;
    club_id: number;
    club_section_id: number;
    folio_reference: string;
    currency: string;
    unit_cost_centavos: number;
    total_centavos: number;
    created_at: Date;
    expires_at: Date;
    issued_by_id: string;
    insurance_cycle_config_id: number | null;
    local_camporee_id: number | null;
    union_camporee_id: number | null;
    lines?: Array<{ sequence: number; beneficiary_user_id: string }>;
  }): Promise<FieldPaymentOrderPdfModel> {
    const config = await this.prisma.field_payment_order_configs.findUnique({
      where: { local_field_id: order.local_field_id },
    });
    if (!config?.active) {
      throw new AppNotFoundException(
        ErrorCode.FIELD_PAYMENT_ORDER_CONFIG_NOT_FOUND,
      );
    }

    const lines = order.lines ?? [];
    const userIds = [
      order.issued_by_id,
      ...lines.map((line) => line.beneficiary_user_id),
    ];
    const [users, names] = await Promise.all([
      this.prisma.users.findMany({
        where: { user_id: { in: userIds } },
        select: {
          user_id: true,
          name: true,
          paternal_last_name: true,
          maternal_last_name: true,
        },
      }),
      this.resolveOrderNames(order),
    ]);

    const nameOf = (userId: string) => {
      const user = users.find((candidate) => candidate.user_id === userId);
      if (!user) {
        return userId;
      }
      return [user.name, user.paternal_last_name, user.maternal_last_name]
        .filter(Boolean)
        .join(' ');
    };

    return {
      folio_reference: order.folio_reference,
      status: order.status,
      purpose_label: PURPOSE_LABELS[order.purpose as OrderPurpose],
      concept: names.concept,
      local_field_name: names.local_field_name,
      club_name: names.club_name,
      section_name: names.section_name,
      issued_by_name: nameOf(order.issued_by_id),
      issued_at: order.created_at,
      expires_at: order.expires_at,
      currency: order.currency,
      unit_cost_centavos: order.unit_cost_centavos,
      total_centavos: order.total_centavos,
      beneficiaries: lines
        .slice()
        .sort((a, b) => a.sequence - b.sequence)
        .map((line) => ({
          sequence: line.sequence,
          full_name: nameOf(line.beneficiary_user_id),
        })),
      payment_instructions: {
        bank_name: config.bank_name,
        bank_account: config.bank_account,
        bank_clabe: config.bank_clabe,
        bank_holder: config.bank_holder,
        cash_instructions: config.cash_instructions,
        extra_notes: config.extra_notes,
      },
    };
  }
}
