import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { escapeLikeWildcards } from '../../common/utils/escape-like';
import {
  AppBadRequestException,
  AppUnprocessableEntityException,
} from '../../common/errors/app.exception';
import {
  accentInsensitiveMatchSql,
  searchTokens,
} from '../../common/search/accent-insensitive';
import { ErrorCode } from '../../common/errors/error-codes';
import { EventsPublisher } from '../shared/events.publisher';
import {
  assertCanOperate,
  assertCanRead,
  clubOrdersWhere,
  assertPanelActor,
  buildMaterialsActor,
  canOperateOn,
  type MaterialsActor,
} from '../shared/materials-actor';
import { lookupScopeFor, resolveOrderId } from '../shared/order-lookup';
import { resolveCollectionAccount } from '../shared/collection-account';
import {
  computeLineTotal,
  computeSubtotal,
  computeTotal,
} from './totals.calculator';
import { assertTransition } from './state-machine';
import { FolioService } from './folio.service';
import { StockService, isLineShort } from './stock.service';
import {
  MATERIALS_LATE_DAYS,
  computeStage,
  linePieces,
  type Stage,
} from './order-stage';
import type { BulkUpdateOrderLinesDto } from './dto/bulk-update-order-lines.dto';
import type { CancelOrderDto } from './dto/cancel-order.dto';
import type { CreateOrderDto } from './dto/create-order.dto';
import type { ListOrdersQueryDto } from './dto/list-orders.query.dto';
import type { OrderCountsQueryDto } from './dto/order-counts.query.dto';
import type { OrderDto } from './dto/order.dto';
import type {
  OrderSummaryV2Dto,
  PaginatedOrdersDto,
} from './dto/order-summary.dto';
import type { UpdateOrderLineDto } from './dto/update-order-line.dto';
import { clubSectionDisplayLabel } from '../../clubs/section-display';

// Shared include shape so every read returns the same enriched order shape
// (lines + product/variant + creator + club_section + local_field + counts).
const ORDER_INCLUDE = {
  lines: {
    include: {
      product: {
        select: {
          id: true,
          sku: true,
          title: true,
          stock: true,
          category: { select: { label: true } },
        },
      },
      variant_option: { select: { id: true, label: true, stock: true } },
    },
  },
  creator: {
    select: {
      user_id: true,
      name: true,
      paternal_last_name: true,
      maternal_last_name: true,
    },
  },
  club_section: {
    select: {
      club_section_id: true,
      club_types: { select: { club_type_id: true, name: true } },
      clubs: { select: { club_id: true, name: true } },
    },
  },
  local_field: {
    select: { local_field_id: true, name: true, abbreviation: true },
  },
  _count: { select: { comprobantes: true } },
} as const;

type OrderRow = Prisma.MaterialOrderGetPayload<{
  include: typeof ORDER_INCLUDE;
}>;

type UserName = { user_id: string; name: string };

/** Extras only the detail route (GET :folio) fills in. */
type DetailExtras = {
  actors: Record<
    | 'created'
    | 'approved'
    | 'validated'
    | 'delivered'
    | 'cancelled'
    | 'refund_done',
    UserName | null
  >;
  collection_preview: OrderDto['collection_preview'];
  viewer: { can_operate: boolean; operator_field_name: string };
};

function fullName(
  user:
    | {
        name: string | null;
        paternal_last_name: string | null;
        maternal_last_name: string | null;
      }
    | undefined,
): string {
  if (!user) return '';
  return [user.name, user.paternal_last_name, user.maternal_last_name]
    .filter(Boolean)
    .join(' ')
    .trim();
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsPublisher,
    private readonly folioService: FolioService,
    private readonly stockService: StockService,
  ) {}

  // -------------------------------------------------------------------------
  // Loading helpers
  // -------------------------------------------------------------------------

  /**
   * Resolves `:folio` (UUID or folio inside the actor's reach) and loads the
   * order with the shared include. 404 `order_not_found` when missing; the
   * caller applies `assertCanRead` / `assertCanOperate` right after.
   */
  private async loadOrder(
    folioOrId: string,
    actor: MaterialsActor,
  ): Promise<OrderRow> {
    const id = await resolveOrderId(
      this.prisma,
      lookupScopeFor(actor),
      folioOrId,
    );
    const order = await this.prisma.materialOrder.findUnique({
      where: { id },
      include: { ...ORDER_INCLUDE },
    });
    if (!order) {
      throw new NotFoundException({
        code: 'order_not_found',
        message: `Order '${folioOrId}' not found`,
      });
    }
    return order;
  }

  private async loadNames(
    ids: Array<string | null | undefined>,
  ): Promise<Map<string, UserName>> {
    const unique = [...new Set(ids.filter((id): id is string => !!id))];
    const names = new Map<string, UserName>();
    if (unique.length === 0) return names;
    const users = await this.prisma.users.findMany({
      where: { user_id: { in: unique } },
      select: {
        user_id: true,
        name: true,
        paternal_last_name: true,
        maternal_last_name: true,
      },
    });
    for (const u of users) {
      names.set(u.user_id, { user_id: u.user_id, name: fullName(u) });
    }
    return names;
  }

  // -------------------------------------------------------------------------
  // T3a.4 — createOrder  (REQ-ORD-001, REQ-ORD-002, SC-01, SC-02)
  // -------------------------------------------------------------------------

  async createOrder(dto: CreateOrderDto, userId: string): Promise<OrderDto> {
    // Validate: at least 1 line (class-validator ArrayMinSize(1) also guards this,
    // but we keep a service-layer check so the service is independently correct)
    if (!dto.lines || dto.lines.length === 0) {
      throw new NotFoundException({
        code: 'validation_error',
        message: 'Order must have at least one line',
      });
    }

    // Derive the local_field this order belongs to from the director's
    // club_section → club. The director's club determines the LF; we never
    // trust a client-supplied local_field_id.
    const section = await this.prisma.club_sections.findUnique({
      where: { club_section_id: dto.club_section_id },
      select: {
        club_section_id: true,
        clubs: { select: { local_field_id: true } },
      },
    });
    if (!section || !section.clubs) {
      throw new NotFoundException({
        code: 'club_section_not_found',
        message: `Club section ${dto.club_section_id} not found`,
      });
    }
    const localFieldId = section.clubs.local_field_id;

    // Collect product IDs + variant IDs for a single bulk fetch
    const productIds = dto.lines.map((l) => l.product_id);
    const variantOptionIds = dto.lines
      .map((l) => l.variant_option_id)
      .filter((id): id is string => !!id);

    // Fetch all referenced products in one query (REQ-ORD-001)
    // Scope to the order's local_field so directors can't order products
    // that belong to a different LF catalog.
    const products = await this.prisma.materialProduct.findMany({
      where: { id: { in: productIds }, local_field_id: localFieldId },
      select: {
        id: true,
        price_centavos: true,
        active: true,
      },
    });

    // Fetch variant options (price precedence over product price)
    const variantOptions =
      variantOptionIds.length > 0
        ? await this.prisma.materialVariantOption.findMany({
            where: { id: { in: variantOptionIds } },
            select: {
              id: true,
              // Variant options don't have their own price; they share the parent product price.
              // Price lives on the product row. This fetch is just for existence validation.
            },
          })
        : [];

    // Build lookup maps
    const productMap = new Map(products.map((p) => [p.id, p]));
    const variantOptionSet = new Set(variantOptions.map((v) => v.id));

    // Validate: all products exist and are active
    const missingIds: string[] = [];
    for (const line of dto.lines) {
      const product = productMap.get(line.product_id);
      if (!product || !product.active) {
        missingIds.push(line.product_id);
      }
      if (
        line.variant_option_id &&
        !variantOptionSet.has(line.variant_option_id)
      ) {
        missingIds.push(line.variant_option_id);
      }
    }

    if (missingIds.length > 0) {
      throw new NotFoundException({
        code: 'product_not_found',
        message: 'One or more products not found or inactive',
        missing_ids: missingIds,
      });
    }

    // D10: shipping is frozen NOW and never recomputed. The default applies
    // only to home delivery; pickup orders pay no shipping. Missing config row
    // → 0 (we don't fail order creation because the campo hasn't filled in
    // their delivery config yet).
    let envio_centavos = 0;
    if (dto.entrega === 'envio') {
      const config = await this.prisma.materialConfig.findUnique({
        where: { local_field_id: localFieldId },
        select: { envio_centavos_default: true },
      });
      envio_centavos = config?.envio_centavos_default ?? 0;
    }

    // Compute line totals (price snapshot from product)
    const computedLines = dto.lines.map((line) => {
      const product = productMap.get(line.product_id)!;
      const price_centavos = product.price_centavos; // variant_option does not carry price; product does
      const line_total_centavos = computeLineTotal(price_centavos, line.qty);

      return {
        product_id: line.product_id,
        variant_option_id: line.variant_option_id ?? null,
        qty: line.qty,
        price_centavos,
        line_total_centavos,
        disponibilidad: 'pendiente' as const,
        qty_disponible: null,
      };
    });

    const subtotal_centavos = computeSubtotal(computedLines);
    const total_centavos = computeTotal(subtotal_centavos, envio_centavos);
    const now = new Date();

    // Atomic insert: allocate folio + create order + lines in one transaction.
    // Folio is assigned at creation (not at approval) so directors can quote
    // a tracking reference from the moment the order is placed. Cancelled
    // en_revision orders therefore burn folios — accepted trade-off.
    const order = await this.prisma.$transaction(async (tx) => {
      const { folio_referencia } = await this.folioService.allocate(
        tx,
        localFieldId,
      );

      const created = await tx.materialOrder.create({
        data: {
          local_field_id: localFieldId,
          club_section_id: dto.club_section_id,
          created_by: userId,
          estado: 'en_revision',
          entrega: dto.entrega,
          notas: dto.notas ?? null,
          subtotal_centavos,
          envio_centavos,
          total_centavos,
          folio_referencia,
          created_at: now,
          step_since: now,
          lines: {
            createMany: {
              data: computedLines,
            },
          },
        },
        include: { ...ORDER_INCLUDE },
      });

      return created;
    });

    this.events.logEvent('order.created', {
      order_id: order.id,
      created_by: userId,
    });

    return this.mapOrder(order);
  }

  // -------------------------------------------------------------------------
  // Line resolution shared by O4 (one line) and O5 (bulk)
  // -------------------------------------------------------------------------

  /**
   * R-arch-4 auto-set: 'disponible' → qty, 'agotado' → 0, 'parcial' needs
   * qty_disponible in [1, line.qty]. Returns the resolved qty_disponible.
   */
  private resolveQtyDisponible(
    line: { qty: number },
    disponibilidad: 'disponible' | 'parcial' | 'agotado',
    qtyDisponible: number | undefined | null,
  ): number {
    if (disponibilidad === 'disponible') return line.qty;
    if (disponibilidad === 'agotado') return 0;
    if (qtyDisponible === undefined || qtyDisponible === null) {
      throw new BadRequestException({
        code: 'qty_disponible_required',
        message: "qty_disponible is required when disponibilidad = 'parcial'",
      });
    }
    if (qtyDisponible < 1 || qtyDisponible > line.qty) {
      throw new BadRequestException({
        code: 'qty_disponible_out_of_range',
        message: `qty_disponible must be >= 1 and <= qty (${line.qty})`,
      });
    }
    return qtyDisponible;
  }

  private assertLinesEditable(order: { estado: string }): void {
    // REQ-ORD-009, SC-15: lines are frozen unless order is in en_revision
    if (order.estado !== 'en_revision') {
      throw new UnprocessableEntityException({
        code: 'lines_frozen',
        message: `Order lines are frozen — order must be in 'en_revision' to edit lines (current: '${order.estado}')`,
      });
    }
  }

  // -------------------------------------------------------------------------
  // T3b.3 — patchLine  (REQ-ORD-006, REQ-ORD-009, R-arch-4, SC-15, SC-16)
  // PATCH /materials/orders/:folio/lines/:lineId
  // -------------------------------------------------------------------------

  async patchLine(
    folio: string,
    lineId: string,
    dto: UpdateOrderLineDto,
    actor: MaterialsActor,
  ): Promise<OrderDto> {
    const order = await this.loadOrder(folio, actor);
    assertCanOperate(actor, order.local_field_id);
    this.assertLinesEditable(order);

    // Find the target line
    const line = order.lines.find((l) => l.id === lineId);
    if (!line) {
      throw new NotFoundException({
        code: 'line_not_found',
        message: `Line '${lineId}' does not belong to order '${folio}'`,
      });
    }

    const resolvedQtyDisponible = this.resolveQtyDisponible(
      line,
      dto.disponibilidad,
      dto.qty_disponible,
    );

    const newLineTotal = computeLineTotal(
      line.price_centavos,
      resolvedQtyDisponible,
    );

    // Atomic transaction: update line, recompute and update order totals
    const updatedOrder = await this.prisma.$transaction(async (tx) => {
      // Update the target line
      await tx.materialOrderLine.update({
        where: { id: lineId },
        data: {
          disponibilidad: dto.disponibilidad,
          qty_disponible: resolvedQtyDisponible,
          line_total_centavos: newLineTotal,
        },
      });

      // Read all lines (including the just-updated one) within the same tx — read-after-write
      const freshLines = await tx.materialOrderLine.findMany({
        where: { order_id: order.id },
        select: { line_total_centavos: true },
      });

      const subtotal_centavos = computeSubtotal(freshLines);
      const total_centavos = computeTotal(
        subtotal_centavos,
        order.envio_centavos,
      );

      // Update order totals
      const updated = await tx.materialOrder.update({
        where: { id: order.id },
        data: { subtotal_centavos, total_centavos },
        include: { ...ORDER_INCLUDE },
      });

      return updated;
    });

    this.events.logEvent('order.line_patched', {
      order_id: order.id,
      line_id: lineId,
      actor_id: actor.userId,
      disponibilidad: dto.disponibilidad,
      qty_disponible: resolvedQtyDisponible,
    });

    return this.mapOrder(updatedOrder);
  }

  // -------------------------------------------------------------------------
  // O5 — bulkPatchLines  (bulk «Marcar N disponibles»)
  // PATCH /materials/orders/:folio/lines
  // -------------------------------------------------------------------------

  async bulkPatchLines(
    folio: string,
    dto: BulkUpdateOrderLinesDto,
    actor: MaterialsActor,
  ): Promise<OrderDto> {
    const order = await this.loadOrder(folio, actor);
    assertCanOperate(actor, order.local_field_id);
    this.assertLinesEditable(order);

    const seen = new Set<string>();
    const changes = dto.lines.map((item) => {
      if (seen.has(item.line_id)) {
        throw new BadRequestException({
          code: 'duplicate_line_id',
          message: `Line '${item.line_id}' appears more than once`,
        });
      }
      seen.add(item.line_id);

      const line = order.lines.find((l) => l.id === item.line_id);
      if (!line) {
        throw new NotFoundException({
          code: 'line_not_found',
          message: `Line '${item.line_id}' does not belong to order '${folio}'`,
        });
      }
      const qty_disponible = this.resolveQtyDisponible(
        line,
        item.disponibilidad,
        item.qty_disponible,
      );
      return {
        id: line.id,
        disponibilidad: item.disponibilidad,
        qty_disponible,
        line_total_centavos: computeLineTotal(
          line.price_centavos,
          qty_disponible,
        ),
      };
    });

    const updatedOrder = await this.prisma.$transaction(async (tx) => {
      for (const change of changes) {
        await tx.materialOrderLine.update({
          where: { id: change.id },
          data: {
            disponibilidad: change.disponibilidad,
            qty_disponible: change.qty_disponible,
            line_total_centavos: change.line_total_centavos,
          },
        });
      }

      // Totals recomputed once, after every line is written.
      const freshLines = await tx.materialOrderLine.findMany({
        where: { order_id: order.id },
        select: { line_total_centavos: true },
      });
      const subtotal_centavos = computeSubtotal(freshLines);
      const total_centavos = computeTotal(
        subtotal_centavos,
        order.envio_centavos,
      );

      return tx.materialOrder.update({
        where: { id: order.id },
        data: { subtotal_centavos, total_centavos },
        include: { ...ORDER_INCLUDE },
      });
    });

    this.events.logEvent('order.lines_patched', {
      order_id: order.id,
      actor_id: actor.userId,
      lines: changes.length,
    });

    return this.mapOrder(updatedOrder);
  }

  // -------------------------------------------------------------------------
  // O1 — list  (REQ-ORD-003, REQ-ORD-004, SC-11)
  // -------------------------------------------------------------------------

  /**
   * Territory decides visibility: club callers see their own orders and those
   * of the section they lead (`clubLocalFieldScope` keeps today's narrowing to their club's field);
   * operate / supervise callers see the fields in their reach, narrowed by
   * `query.local_field_id` (outside reach → 403 local_field_scope_violation).
   */
  async list(
    query: ListOrdersQueryDto,
    actor: MaterialsActor,
    clubLocalFieldScope?: number | number[],
  ): Promise<PaginatedOrdersDto> {
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 20));
    const skip = (page - 1) * pageSize;

    const and: Prisma.MaterialOrderWhereInput[] = [];

    if (actor.mode === 'club') {
      and.push(clubOrdersWhere(actor));
      if (clubLocalFieldScope !== undefined) {
        and.push({
          local_field_id: Array.isArray(clubLocalFieldScope)
            ? { in: clubLocalFieldScope }
            : clubLocalFieldScope,
        });
      }
    } else {
      const scoped = this.panelFieldWhere(actor, query.local_field_id);
      if (scoped) and.push(scoped);
    }

    if (query.estado) and.push({ estado: query.estado });
    if (query.club_section_id !== undefined) {
      and.push({ club_section_id: query.club_section_id });
    }
    if (query.club_id !== undefined) {
      and.push({ club_section: { main_club_id: query.club_id } });
    }
    if (query.entrega) and.push({ entrega: query.entrega });

    const queueWhere = this.queueWhere(query);
    if (queueWhere) and.push(queueWhere);

    const tokens = searchTokens(query.q);
    if (tokens.length > 0) {
      // Names match ignoring accents; Prisma cannot fold them, so the matching
      // creators and clubs are found in SQL first.
      const [creators, clubs] = await Promise.all([
        this.prisma.$queryRaw<{ id: string }[]>(
          Prisma.sql`SELECT u.user_id AS id FROM users u WHERE ${accentInsensitiveMatchSql(
            ['u.name', 'u.paternal_last_name', 'u.maternal_last_name'],
            tokens,
          )}`,
        ),
        this.prisma.$queryRaw<{ id: number }[]>(
          Prisma.sql`SELECT c.club_id AS id FROM clubs c WHERE ${accentInsensitiveMatchSql(
            ['c.name'],
            tokens,
          )}`,
        ),
      ]);
      and.push({
        OR: [
          {
            folio_referencia: {
              contains: escapeLikeWildcards(query.q!),
              mode: 'insensitive',
            },
          },
          { created_by: { in: creators.map((row) => row.id) } },
          {
            club_section: {
              main_club_id: { in: clubs.map((row) => Number(row.id)) },
            },
          },
        ],
      });
    }

    const where: Prisma.MaterialOrderWhereInput =
      and.length > 0 ? { AND: and } : {};

    // Fixed number of queries per page: orders, count, lines of the page
    // (with the stock they are checked against), receipts of the page. The
    // triage signals (payment data, receipt mismatch, shortage) are computed
    // from these; never one query per order.
    const [rows, total] = await Promise.all([
      this.prisma.materialOrder.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: this.listOrderBy(query),
        select: {
          id: true,
          folio_referencia: true,
          estado: true,
          entrega: true,
          created_at: true,
          created_by: true,
          step_since: true,
          approved_at: true,
          paid_at: true,
          delivered_at: true,
          cancelled_at: true,
          cancel_reason: true,
          refund_pending: true,
          refund_done_at: true,
          subtotal_centavos: true,
          total_centavos: true,
          bank_name: true,
          bank_account_clabe: true,
          creator: {
            select: {
              name: true,
              paternal_last_name: true,
            },
          },
          local_field: {
            select: { local_field_id: true, name: true, abbreviation: true },
          },
          club_section: {
            select: {
              club_section_id: true,
              club_types: { select: { club_type_id: true, name: true } },
              clubs: { select: { club_id: true, name: true } },
            },
          },
        },
      }),
      this.prisma.materialOrder.count({ where }),
    ]);

    const ids = rows.map((r) => r.id);
    const [lines, receipts] =
      ids.length === 0
        ? [[], []]
        : await Promise.all([
            this.prisma.materialOrderLine.findMany({
              where: { order_id: { in: ids } },
              select: {
                order_id: true,
                qty: true,
                disponibilidad: true,
                qty_disponible: true,
                product: { select: { stock: true } },
                variant_option: { select: { stock: true } },
              },
            }),
            this.prisma.materialComprobante.findMany({
              where: { order_id: { in: ids } },
              select: {
                order_id: true,
                status: true,
                monto_centavos: true,
                created_at: true,
              },
            }),
          ]);

    const reviewIds = new Set(
      rows.filter((r) => r.estado === 'en_revision').map((r) => r.id),
    );
    const linesByOrder = new Map<
      string,
      { count: number; unresolved: number; pieces: number; short: boolean }
    >();
    for (const l of lines) {
      const acc = linesByOrder.get(l.order_id) ?? {
        count: 0,
        unresolved: 0,
        pieces: 0,
        short: false,
      };
      acc.count += 1;
      if (l.disponibilidad === 'pendiente') acc.unresolved += 1;
      const pieces = linePieces(l);
      acc.pieces += pieces;
      // Shortage: only while the order is in review; an unavailable line
      // (agotado → 0 pieces) is ignored, like approve skips it.
      if (
        reviewIds.has(l.order_id) &&
        isLineShort(
          pieces,
          l.product?.stock ?? 0,
          l.variant_option ? l.variant_option.stock : null,
        )
      ) {
        acc.short = true;
      }
      linesByOrder.set(l.order_id, acc);
    }
    const receiptsByOrder = new Map<
      string,
      {
        pending: number;
        rejected: number;
        paid: number | null;
        latestPending: { at: number; amount: number | null } | null;
      }
    >();
    for (const c of receipts) {
      const acc = receiptsByOrder.get(c.order_id) ?? {
        pending: 0,
        rejected: 0,
        paid: null,
        latestPending: null,
      };
      if (c.status === 'pendiente') {
        acc.pending += 1;
        const at = c.created_at ? new Date(c.created_at).getTime() : 0;
        if (!acc.latestPending || at >= acc.latestPending.at) {
          acc.latestPending = { at, amount: c.monto_centavos ?? null };
        }
      } else if (c.status === 'rechazado') acc.rejected += 1;
      else if (c.status === 'aprobado') acc.paid = c.monto_centavos;
      receiptsByOrder.set(c.order_id, acc);
    }

    const data: OrderSummaryV2Dto[] = rows.map((r) => {
      const l = linesByOrder.get(r.id) ?? {
        count: 0,
        unresolved: 0,
        pieces: 0,
        short: false,
      };
      const c = receiptsByOrder.get(r.id) ?? {
        pending: 0,
        rejected: 0,
        paid: null,
        latestPending: null,
      };
      return {
        id: r.id,
        folio_referencia: r.folio_referencia,
        estado: r.estado,
        created_at: r.created_at,
        created_by: r.created_by,
        director: {
          nombre: [r.creator.name, r.creator.paternal_last_name]
            .filter(Boolean)
            .join(' '),
          club: clubSectionDisplayLabel(
            r.club_section.clubs?.name,
            r.club_section.club_types?.name,
          ),
        },
        subtotal_centavos: r.subtotal_centavos,
        total_centavos: r.total_centavos,
        stage: computeStage(r.estado, c.pending),
        step_since: r.step_since,
        local_field: {
          local_field_id: r.local_field.local_field_id,
          name: r.local_field.name ?? '',
          abbreviation: r.local_field.abbreviation,
        },
        club: {
          club_id: r.club_section.clubs?.club_id ?? 0,
          name: r.club_section.clubs?.name ?? '',
        },
        section: {
          club_section_id: r.club_section.club_section_id,
          club_type_id: r.club_section.club_types?.club_type_id ?? 0,
          club_type_name: r.club_section.club_types?.name ?? '',
        },
        entrega: r.entrega,
        lines_count: l.count,
        unresolved_lines: l.unresolved,
        pieces: l.pieces,
        receipts: {
          pending: c.pending,
          rejected: c.rejected,
          // D7: the difference is shown, never blocks. Latest pending receipt
          // vs the order total; no pending receipt or no amount → false.
          mismatch:
            c.latestPending !== null &&
            c.latestPending.amount !== null &&
            c.latestPending.amount !== r.total_centavos,
        },
        has_payment_data:
          r.estado !== 'en_revision' && !!r.bank_name && !!r.bank_account_clabe,
        shortage: r.estado === 'en_revision' && l.short,
        approved_at: r.approved_at,
        paid_at: r.paid_at,
        delivered_at: r.delivered_at,
        cancelled_at: r.cancelled_at,
        cancel_reason: r.cancel_reason,
        refund_pending: r.refund_pending,
        refund_done_at: r.refund_done_at,
        paid_centavos: c.paid,
      };
    });

    return { data, total, page, pageSize };
  }

  /** Field filter of the panel modes; `requested` must sit inside the reach. */
  private panelFieldWhere(
    actor: MaterialsActor,
    requested: number | undefined,
  ): Prisma.MaterialOrderWhereInput | null {
    const reach = actor.readLocalFieldIds;
    if (requested !== undefined) {
      if (reach !== 'all' && !reach.includes(requested)) {
        throw new ForbiddenException({
          code: 'local_field_scope_violation',
          message: 'That local_field is outside your territory.',
        });
      }
      return { local_field_id: requested };
    }
    return reach === 'all' ? null : { local_field_id: { in: reach } };
  }

  /** `todo` = review + receipt + deliver (what the Local Field has to do). */
  private todoWhere(
    step?: 'review' | 'receipt' | 'deliver',
  ): Prisma.MaterialOrderWhereInput {
    const review: Prisma.MaterialOrderWhereInput = { estado: 'en_revision' };
    const receipt: Prisma.MaterialOrderWhereInput = {
      estado: 'aprobada',
      comprobantes: { some: { status: 'pendiente' } },
    };
    const deliver: Prisma.MaterialOrderWhereInput = { estado: 'pagada' };
    if (step === 'review') return review;
    if (step === 'receipt') return receipt;
    if (step === 'deliver') return deliver;
    return { OR: [review, receipt, deliver] };
  }

  private queueWhere(
    query: ListOrdersQueryDto,
  ): Prisma.MaterialOrderWhereInput | null {
    switch (query.queue) {
      case 'todo':
        return this.todoWhere(query.step);
      case 'waiting':
        return {
          estado: 'aprobada',
          comprobantes: { none: { status: 'pendiente' } },
        };
      case 'refunds':
        return { estado: 'cancelada', refund_pending: true };
      case 'closed':
        return query.closed
          ? { estado: query.closed }
          : { estado: { in: ['entregada', 'cancelada'] } };
      default:
        return null;
    }
  }

  private listOrderBy(
    query: ListOrdersQueryDto,
  ): Prisma.MaterialOrderOrderByWithRelationInput[] {
    const sort =
      query.sort ??
      (query.queue === 'closed'
        ? '-step_since'
        : query.queue
          ? 'step_since'
          : '-created_at');
    // `id` keeps pages stable when several orders share a timestamp.
    if (sort === 'step_since') return [{ step_since: 'asc' }, { id: 'asc' }];
    if (sort === '-step_since') return [{ step_since: 'desc' }, { id: 'asc' }];
    return [{ created_at: 'desc' }, { id: 'asc' }];
  }

  // -------------------------------------------------------------------------
  // O2 — counts  (panel only)
  // GET /materials/orders/counts
  // -------------------------------------------------------------------------

  async counts(query: OrderCountsQueryDto, actor: MaterialsActor) {
    assertPanelActor(actor);
    const scoped = this.panelFieldWhere(actor, query.local_field_id);
    const base: Prisma.MaterialOrderWhereInput = scoped ?? {};
    const lateCutoff = new Date(
      Date.now() - MATERIALS_LATE_DAYS * 24 * 60 * 60 * 1000,
    );
    const todo = this.todoWhere();
    const reach = actor.readLocalFieldIds;

    const [byEstado, receipt, refunds, late, oldest, fields] =
      await Promise.all([
        this.prisma.materialOrder.groupBy({
          by: ['estado'],
          where: base,
          _count: { _all: true },
        }),
        this.prisma.materialOrder.count({
          where: { AND: [base, this.todoWhere('receipt')] },
        }),
        this.prisma.materialOrder.count({
          where: { AND: [base, { estado: 'cancelada', refund_pending: true }] },
        }),
        this.prisma.materialOrder.count({
          where: { AND: [base, todo, { step_since: { lt: lateCutoff } }] },
        }),
        this.prisma.materialOrder.findFirst({
          where: { AND: [base, todo] },
          orderBy: [{ step_since: 'asc' }, { id: 'asc' }],
          select: { id: true, estado: true, step_since: true },
        }),
        this.prisma.local_fields.findMany({
          where:
            reach === 'all'
              ? { active: true }
              : { local_field_id: { in: reach } },
          orderBy: { name: 'asc' },
          select: { local_field_id: true, name: true },
        }),
      ]);

    const accounts = await resolveCollectionAccount(
      this.prisma,
      fields.map((f) => f.local_field_id),
    );

    const countOf = (estado: string) =>
      byEstado.find((g) => g.estado === estado)?._count._all ?? 0;
    const review = countOf('en_revision');
    const deliver = countOf('pagada');
    const approved = countOf('aprobada');

    const tier = actor.tier;
    const level =
      tier.level === 'all' ||
      tier.level === 'division' ||
      tier.level === 'union' ||
      tier.level === 'local_field'
        ? tier.level
        : 'all';
    const scopeId =
      tier.level === 'division'
        ? tier.divisionId
        : tier.level === 'union'
          ? tier.unionId
          : tier.level === 'local_field'
            ? tier.localFieldId
            : null;

    return {
      viewer: {
        mode: actor.mode === 'operate' ? 'operate' : 'supervise',
        scope: { level, id: scopeId },
        can_operate: actor.mode === 'operate',
        multi_field: fields.length > 1,
        fields: fields.map((f) => ({
          local_field_id: f.local_field_id,
          name: f.name,
          has_account: !!accounts.get(f.local_field_id),
        })),
      },
      todo: {
        total: review + receipt + deliver,
        review,
        receipt,
        deliver,
        late,
        oldest: oldest
          ? {
              order_id: oldest.id,
              stage: computeStage(oldest.estado, 1) as
                'review' | 'receipt' | 'deliver',
              step_since: oldest.step_since.toISOString(),
            }
          : null,
      },
      waiting: Math.max(0, approved - receipt),
      refunds,
      closed: countOf('entregada') + countOf('cancelada'),
    };
  }

  // -------------------------------------------------------------------------
  // O3 — getByFolio + historial alias  (REQ-ORD-005, SC-11)
  // -------------------------------------------------------------------------

  /**
   * Full order (lines, comprobantes count, actors, collection preview).
   * Club: own orders and those of their section. Panel: orders of the fields
   * in reach. A miss is 404.
   */
  async getByFolio(folio: string, actor: MaterialsActor): Promise<OrderDto> {
    const order = await this.loadOrder(folio, actor);
    assertCanRead(actor, order);

    const pendingReceipts =
      order.estado === 'aprobada'
        ? await this.prisma.materialComprobante.count({
            where: { order_id: order.id, status: 'pendiente' },
          })
        : 0;

    const names = await this.loadNames([
      order.created_by,
      order.approved_by,
      order.validated_by,
      order.delivered_by,
      order.cancelled_by,
      order.refund_done_by,
    ]);
    const nameOf = (id: string | null) => (id ? (names.get(id) ?? null) : null);

    let collection_preview: OrderDto['collection_preview'] = null;
    if (order.estado === 'en_revision') {
      const [accounts, config] = await Promise.all([
        resolveCollectionAccount(this.prisma, [order.local_field_id]),
        this.prisma.materialConfig.findUnique({
          where: { local_field_id: order.local_field_id },
          select: { pickup_address: true },
        }),
      ]);
      const account = accounts.get(order.local_field_id) ?? null;
      collection_preview = {
        account: account
          ? {
              bank_name: account.bank_name,
              account_holder: account.account_holder,
              clabe: account.clabe,
              source: account.source,
            }
          : null,
        pickup_address: config?.pickup_address ?? null,
      };
    }

    return this.mapOrder(order, {
      pendingReceipts,
      detail: {
        actors: {
          created: nameOf(order.created_by),
          approved: nameOf(order.approved_by),
          validated: nameOf(order.validated_by),
          delivered: nameOf(order.delivered_by),
          cancelled: nameOf(order.cancelled_by),
          refund_done: nameOf(order.refund_done_by),
        },
        collection_preview,
        viewer: {
          can_operate: canOperateOn(actor, order.local_field_id),
          operator_field_name: order.local_field.name ?? '',
        },
      },
    });
  }

  /**
   * historial — the club's view for any caller, regardless of permissions:
   * own orders, plus those of the section they lead (`clubSectionId`).
   * REQ-ORD-005: never widened to a field, even with materiales:approve.
   */
  async historial(
    query: ListOrdersQueryDto,
    userId: string,
    localFieldId: number | number[] | undefined,
    clubSectionId: number | null = null,
  ): Promise<PaginatedOrdersDto> {
    // local_field still applies: a director only sees orders within their LF
    // (which already matches every order of their section).
    return this.list(
      query,
      buildMaterialsActor(userId, { level: 'open' }, [], clubSectionId),
      localFieldId,
    );
  }

  // -------------------------------------------------------------------------
  // T3b.4 — approve  (REQ-ORD-007, REQ-ORD-008, REQ-INV-004, REQ-CFG-003,
  //                    SC-03, SC-04, SC-07, SC-18)  + D9 + D10
  // POST /materials/orders/:folio/approve
  // -------------------------------------------------------------------------

  async approve(folioOrId: string, actor: MaterialsActor): Promise<OrderDto> {
    const order = await this.loadOrder(folioOrId, actor);
    assertCanOperate(actor, order.local_field_id);

    // REQ-ORD-012: assert valid state transition en_revision → aprobada
    assertTransition(order.estado, 'aprobada');

    // REQ-ORD-007, SC-04: all lines must have a resolved disponibilidad (not 'pendiente')
    const unresolvedLines = order.lines.filter(
      (l) => l.disponibilidad === 'pendiente',
    );
    if (unresolvedLines.length > 0) {
      throw new UnprocessableEntityException({
        code: 'unresolved_lines',
        message: 'All lines must be resolved before approval',
        line_ids: unresolvedLines.map((l) => l.id),
      });
    }

    // D9: no usable collection account → nothing is written.
    const accounts = await resolveCollectionAccount(this.prisma, [
      order.local_field_id,
    ]);
    const account = accounts.get(order.local_field_id) ?? null;
    if (!account) {
      throw new AppUnprocessableEntityException(
        ErrorCode.MATERIALS_COLLECTION_ACCOUNT_MISSING,
      );
    }

    const config = await this.prisma.materialConfig.findUnique({
      where: { local_field_id: order.local_field_id },
      select: { pickup_address: true },
    });

    const now = new Date();

    // Atomic transaction: lock products + decrement stock + snapshot bank +
    // mark approved. Folio is NOT (re-)allocated here — it was assigned at
    // creation time so the director can quote it from the moment they place
    // the order.
    const updatedOrder = await this.prisma.$transaction(async (tx) => {
      // REQ-INV-004: decrement stock (throws 409 insufficient_stock on failure)
      await this.stockService.decrementForApproval(tx, order.lines);

      // D10: shipping was frozen at creation; the total never changes here.
      const subtotal_centavos = computeSubtotal(order.lines);
      const total_centavos = computeTotal(
        subtotal_centavos,
        order.envio_centavos,
      );

      // Persist state transition + bank snapshot + totals (folio stays)
      const updated = await tx.materialOrder.update({
        where: { id: order.id },
        data: {
          estado: 'aprobada',
          approved_at: now,
          approved_by: actor.userId,
          step_since: now,
          subtotal_centavos,
          total_centavos,
          // Bank config snapshot (REQ-CFG-003, ADR-4): the effective account
          bank_name: account.bank_name,
          bank_account_clabe: account.clabe,
          account_holder: account.account_holder,
          pickup_address: config?.pickup_address ?? null,
        },
        include: { ...ORDER_INCLUDE },
      });

      return updated;
    });

    this.events.logEvent('order.approved', {
      order_id: order.id,
      folio_referencia: updatedOrder.folio_referencia,
      approved_by: actor.userId,
    });

    return this.mapOrder(updatedOrder);
  }

  // -------------------------------------------------------------------------
  // T3b.5 — cancel  (REQ-ORD-010, REQ-INV-005, SC-08, SC-09)
  // POST /materials/orders/:folio/cancel
  // -------------------------------------------------------------------------

  async cancel(
    folioOrId: string,
    dto: CancelOrderDto,
    actor: MaterialsActor,
  ): Promise<OrderDto> {
    const order = await this.loadOrder(folioOrId, actor);
    const currentEstado = order.estado;

    if (actor.mode === 'club') {
      // The section reads the order; only who made it cancels it.
      assertCanRead(actor, order);
      if (order.created_by !== actor.userId) {
        throw new ForbiddenException({
          code: 'order_access_denied',
          message: 'Only who made the order can cancel it',
        });
      }
    } else {
      assertCanOperate(actor, order.local_field_id);
    }

    // REQ-ORD-012: assert valid transition (throws 422 state_machine_violation for terminal states)
    assertTransition(currentEstado, 'cancelada');

    // Permission rules (spec §3 state machine table):
    //   en_revision  → club (own) OR campo local (operator)
    //   aprobada     → campo local only
    //   pagada       → campo local only
    if (actor.mode === 'club' && currentEstado !== 'en_revision') {
      throw new ForbiddenException({
        code: 'cancel_forbidden',
        message: 'Only campo local can cancel an approved or paid order',
      });
    }

    // Operators explain the cancellation (>= 10 chars once trimmed); the app
    // lets the club send any non-empty reason.
    if (actor.mode !== 'club' && dto.cancel_reason.trim().length < 10) {
      throw new AppBadRequestException(
        ErrorCode.MATERIALS_CANCEL_REASON_TOO_SHORT,
      );
    }

    const now = new Date();
    const needsStockRestore =
      currentEstado === 'aprobada' || currentEstado === 'pagada';
    const refund_pending = currentEstado === 'pagada';

    const updatedOrder = await this.prisma.$transaction(async (tx) => {
      // REQ-INV-005: restore stock if order had been approved (stock was decremented)
      if (needsStockRestore) {
        await this.stockService.restoreForCancel(tx, order.lines);
      }

      const updated = await tx.materialOrder.update({
        where: { id: order.id },
        data: {
          estado: 'cancelada',
          cancelled_at: now,
          cancelled_by: actor.userId,
          cancel_reason: dto.cancel_reason,
          step_since: now,
          ...(refund_pending ? { refund_pending: true } : {}),
        },
        include: { ...ORDER_INCLUDE },
      });

      return updated;
    });

    this.events.logEvent('order.cancelled', {
      order_id: order.id,
      previous_state: currentEstado,
      cancel_reason: dto.cancel_reason,
    });

    return this.mapOrder(updatedOrder);
  }

  // -------------------------------------------------------------------------
  // T3b.6 — deliver  (REQ-ORD-011, SC — terminal transition)
  // POST /materials/orders/:folio/deliver
  // -------------------------------------------------------------------------

  async deliver(folioOrId: string, actor: MaterialsActor): Promise<OrderDto> {
    const order = await this.loadOrder(folioOrId, actor);
    assertCanOperate(actor, order.local_field_id);

    // REQ-ORD-012: assert pagada → entregada (throws 422 for any other current state)
    assertTransition(order.estado, 'entregada');

    const now = new Date();

    const updatedOrder = await this.prisma.materialOrder.update({
      where: { id: order.id },
      data: {
        estado: 'entregada',
        delivered_at: now,
        delivered_by: actor.userId,
        step_since: now,
      },
      include: { ...ORDER_INCLUDE },
    });

    this.events.logEvent('order.delivered', { order_id: order.id });

    return this.mapOrder(updatedOrder);
  }

  // -------------------------------------------------------------------------
  // O9 — refundDone  (D5)
  // POST /materials/orders/:folio/refund-done
  // -------------------------------------------------------------------------

  async refundDone(
    folioOrId: string,
    actor: MaterialsActor,
  ): Promise<OrderDto> {
    const order = await this.loadOrder(folioOrId, actor);
    assertCanOperate(actor, order.local_field_id);

    if (order.estado !== 'cancelada' || !order.refund_pending) {
      throw new AppUnprocessableEntityException(
        ErrorCode.MATERIALS_REFUND_NOT_PENDING,
      );
    }

    const updatedOrder = await this.prisma.materialOrder.update({
      where: { id: order.id },
      data: {
        refund_pending: false,
        refund_done_at: new Date(),
        refund_done_by: actor.userId,
      },
      include: { ...ORDER_INCLUDE },
    });

    this.events.logEvent('order.refund_done', {
      order_id: order.id,
      refund_done_by: actor.userId,
    });

    return this.mapOrder(updatedOrder);
  }

  // -------------------------------------------------------------------------
  // Private mapper
  // -------------------------------------------------------------------------

  private mapOrder(
    order: OrderRow,
    extra: { pendingReceipts?: number; detail?: DetailExtras } = {},
  ): OrderDto {
    const detail = extra.detail;
    const stage: Stage = computeStage(order.estado, extra.pendingReceipts ?? 0);
    const showStock = detail !== undefined && order.estado === 'en_revision';

    return {
      id: order.id,
      folio_referencia: order.folio_referencia,
      estado: order.estado,
      club_section_id: order.club_section_id,
      created_by: order.created_by,
      approved_by: order.approved_by,
      validated_by: order.validated_by,
      delivered_by: order.delivered_by,
      cancelled_by: order.cancelled_by,
      subtotal_centavos: order.subtotal_centavos,
      envio_centavos: order.envio_centavos,
      total_centavos: order.total_centavos,
      entrega: order.entrega,
      notas: order.notas,
      cancel_reason: order.cancel_reason,
      refund_pending: order.refund_pending,
      bank_name: order.bank_name,
      bank_account_clabe: order.bank_account_clabe,
      account_holder: order.account_holder,
      pickup_address: order.pickup_address,
      created_at: order.created_at,
      approved_at: order.approved_at,
      paid_at: order.paid_at,
      delivered_at: order.delivered_at,
      cancelled_at: order.cancelled_at,
      lines: order.lines.map((l) => ({
        id: l.id,
        product_id: l.product_id,
        variant_option_id: l.variant_option_id,
        qty: l.qty,
        price_centavos: l.price_centavos,
        disponibilidad: l.disponibilidad,
        qty_disponible: l.qty_disponible,
        line_total_centavos: l.line_total_centavos,
        product: l.product
          ? {
              id: l.product.id,
              sku: l.product.sku,
              title: l.product.title,
              ...(detail
                ? { category_label: l.product.category?.label ?? '' }
                : {}),
            }
          : null,
        variant_option: l.variant_option
          ? { id: l.variant_option.id, label: l.variant_option.label }
          : null,
        ...(detail
          ? {
              stock_today: showStock
                ? (l.variant_option?.stock ?? l.product?.stock ?? null)
                : null,
            }
          : {}),
      })),
      comprobantes_count: order._count.comprobantes,
      director: {
        nombre:
          [
            order.creator.name,
            order.creator.paternal_last_name,
            order.creator.maternal_last_name,
          ]
            .filter(Boolean)
            .join(' ')
            .trim() || null,
        club:
          clubSectionDisplayLabel(
            order.club_section?.clubs?.name,
            order.club_section?.club_types?.name,
          ) || null,
        user_id: order.creator.user_id,
      },
      local_field: {
        local_field_id: order.local_field.local_field_id,
        name: order.local_field.name,
        abbreviation: order.local_field.abbreviation,
      },
      stage,
      step_since: order.step_since,
      refund_done_at: order.refund_done_at,
      club: order.club_section?.clubs
        ? {
            club_id: order.club_section.clubs.club_id,
            name: order.club_section.clubs.name ?? '',
          }
        : null,
      section: order.club_section
        ? {
            club_section_id: order.club_section.club_section_id,
            club_type_id: order.club_section.club_types?.club_type_id ?? 0,
            club_type_name: order.club_section.club_types?.name ?? '',
          }
        : null,
      ...(detail
        ? {
            actors: detail.actors,
            collection_preview: detail.collection_preview,
            viewer: detail.viewer,
          }
        : {}),
    };
  }
}
