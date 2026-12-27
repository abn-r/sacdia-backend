import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ParseUuidParamPipe } from '../../common/pipes/parse-uuid-param.pipe';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  AuthorizationResource,
  RequirePermissions,
} from '../../common/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/guards';
import { PrismaService } from '../../prisma/prisma.service';
import {
  MATERIALS_APPROVE,
  MATERIALS_CREATE,
  MATERIALS_DELIVER,
  MATERIALS_READ,
} from '../shared/permissions';
import { resolveMaterialsListLocalFieldId } from '../shared/actor-local-field';
import {
  materialsSectionOf,
  resolveMaterialsActor,
} from '../shared/materials-actor';
import { OrdersService } from './orders.service';
import { BulkUpdateOrderLinesDto } from './dto/bulk-update-order-lines.dto';
import { CancelOrderDto } from './dto/cancel-order.dto';
import { OrderCountsQueryDto } from './dto/order-counts.query.dto';
import { CreateOrderDto } from './dto/create-order.dto';
import { ListOrdersQueryDto } from './dto/list-orders.query.dto';
import { UpdateOrderLineDto } from './dto/update-order-line.dto';
import { OrderDto } from './dto/order.dto';
import { PaginatedOrdersDto } from './dto/order-summary.dto';

@ApiTags('Materials — Orders')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@AuthorizationResource({ type: 'active_assignment' })
@Controller('materials/orders')
export class OrdersController {
  constructor(
    private readonly ordersService: OrdersService,
    private readonly prisma: PrismaService,
  ) {}

  // LF-scoped callers see only their LF's orders; unscoped admin/super-admin
  // see everything unless they pass ?local_field_id=N.
  private async resolveLfForRead(
    req: any,
    localFieldIdParam: string | undefined,
  ): Promise<number | number[] | undefined> {
    const parsed =
      localFieldIdParam !== undefined ? parseInt(localFieldIdParam, 10) : NaN;
    return resolveMaterialsListLocalFieldId(
      this.prisma,
      req.authorization,
      Number.isFinite(parsed) ? parsed : undefined,
    );
  }

  // ---------------------------------------------------------------------------
  // POST /api/v1/materials/orders
  // REQ-ORD-001, REQ-ORD-002, SC-01, SC-02
  // ---------------------------------------------------------------------------

  @Post()
  @RequirePermissions(MATERIALS_CREATE)
  // The order shows up to the whole board of the section: the caller must
  // belong to its club.
  @AuthorizationResource({
    type: 'active_assignment',
    bind: [{ kind: 'club_section', source: 'body', field: 'club_section_id' }],
  })
  @ApiOperation({ summary: 'Create a new order' })
  @ApiResponse({ status: 201, type: OrderDto })
  @ApiResponse({ status: 404, description: 'Product not found or inactive' })
  create(@Body() dto: CreateOrderDto, @Request() req: any): Promise<OrderDto> {
    const userId: string = req.user.sub;
    return this.ordersService.createOrder(dto, userId);
  }

  // ---------------------------------------------------------------------------
  // GET /api/v1/materials/orders/history
  // REQ-ORD-005 — MUST be declared BEFORE /:folio (static before param — R-1 rule)
  // Always the club's view: own orders and those of the section the caller
  // leads, regardless of permissions.
  // ---------------------------------------------------------------------------

  @Get('history')
  @RequirePermissions(MATERIALS_READ)
  @ApiOperation({
    summary:
      "Order history of the club: the caller's own orders and those of the section of their active assignment",
  })
  @ApiResponse({ status: 200, type: PaginatedOrdersDto })
  async history(
    @Query() query: ListOrdersQueryDto,
    @Request() req: any,
    @Query('local_field_id') localFieldIdParam?: string,
  ): Promise<PaginatedOrdersDto> {
    const userId: string = req.user.sub;
    const localFieldId = await this.resolveLfForRead(req, localFieldIdParam);
    return this.ordersService.historial(
      query,
      userId,
      localFieldId,
      materialsSectionOf(req.authorization),
    );
  }

  // ---------------------------------------------------------------------------
  // GET /api/v1/materials/orders
  // REQ-ORD-003, REQ-ORD-004, SC-11
  // Visibility is server-side and by territory: club callers see their own
  // orders and their section's; operate / supervise callers see the fields in their reach.
  // ---------------------------------------------------------------------------

  @Get()
  @RequirePermissions(MATERIALS_READ)
  @ApiOperation({
    summary:
      'List orders (own and section for the club; by territory, queue, step and sort for the panel)',
  })
  @ApiResponse({ status: 200, type: PaginatedOrdersDto })
  @ApiResponse({
    status: 403,
    description:
      'ADMIN_USER_SCOPE_MISSING or local_field_scope_violation (outside reach)',
  })
  async list(
    @Query() query: ListOrdersQueryDto,
    @Request() req: any,
    @Query('local_field_id') localFieldIdParam?: string,
  ): Promise<PaginatedOrdersDto> {
    const actor = await resolveMaterialsActor(this.prisma, req);
    // Club callers keep today's narrowing to their club's local field.
    const clubLocalFieldScope =
      actor.mode === 'club'
        ? await this.resolveLfForRead(req, localFieldIdParam)
        : undefined;
    return this.ordersService.list(query, actor, clubLocalFieldScope);
  }

  // ---------------------------------------------------------------------------
  // GET /api/v1/materials/orders/counts
  // Panel only. MUST be declared BEFORE GET :folio.
  // ---------------------------------------------------------------------------

  @Get('counts')
  @RequirePermissions(MATERIALS_READ)
  @AuthorizationResource({
    type: 'active_assignment',
    bind: [
      {
        kind: 'local_field',
        source: 'query',
        field: 'local_field_id',
        optional: true,
      },
    ],
  })
  @ApiOperation({
    summary:
      'Queue counters, late orders, oldest order and viewer scope (panel only)',
  })
  @ApiResponse({ status: 200, description: 'Counters for the panel queues' })
  @ApiResponse({
    status: 403,
    description:
      'MATERIALS_PANEL_SCOPE_REQUIRED (club caller) or ADMIN_USER_SCOPE_MISSING',
  })
  async counts(@Query() query: OrderCountsQueryDto, @Request() req: any) {
    const actor = await resolveMaterialsActor(this.prisma, req);
    return this.ordersService.counts(query, actor);
  }

  // ---------------------------------------------------------------------------
  // PATCH /api/v1/materials/orders/:folio/lines
  // Bulk «Marcar N disponibles». Declared before :folio/lines/:lineId.
  // ---------------------------------------------------------------------------

  @Patch(':folio/lines')
  @RequirePermissions(MATERIALS_APPROVE)
  @ApiOperation({
    summary:
      'Resolve several lines at once (operator only, en_revision orders only)',
  })
  @ApiParam({
    name: 'folio',
    type: String,
    description: 'Order UUID (preferred) or folio_referencia',
  })
  @ApiResponse({ status: 200, type: OrderDto })
  @ApiResponse({
    status: 400,
    description: 'qty_disponible_required or qty_disponible_out_of_range',
  })
  @ApiResponse({
    status: 403,
    description: 'MATERIALS_SUPERVISE_ONLY (union / division)',
  })
  @ApiResponse({ status: 404, description: 'Order or line not found' })
  @ApiResponse({
    status: 422,
    description: 'lines_frozen — order not in en_revision',
  })
  async bulkPatchLines(
    @Param('folio') folio: string,
    @Body() dto: BulkUpdateOrderLinesDto,
    @Request() req: any,
  ): Promise<OrderDto> {
    const actor = await resolveMaterialsActor(this.prisma, req);
    return this.ordersService.bulkPatchLines(folio, dto, actor);
  }

  // ---------------------------------------------------------------------------
  // PATCH /api/v1/materials/orders/:folio/lines/:lineId
  // REQ-ORD-006, REQ-ORD-009, R-arch-4, SC-15, SC-16
  // ---------------------------------------------------------------------------

  @Patch(':folio/lines/:lineId')
  @RequirePermissions(MATERIALS_APPROVE)
  @ApiOperation({
    summary:
      'Update line availability (campo local only, en_revision orders only)',
  })
  @ApiParam({ name: 'folio', type: String })
  @ApiParam({ name: 'lineId', type: String, description: 'Line UUID' })
  @ApiResponse({ status: 200, type: OrderDto })
  @ApiResponse({
    status: 400,
    description: 'qty_disponible_required or qty_disponible_out_of_range',
  })
  @ApiResponse({
    status: 403,
    description: 'MATERIALS_SUPERVISE_ONLY (union / division)',
  })
  @ApiResponse({ status: 404, description: 'Order or line not found' })
  @ApiResponse({
    status: 422,
    description: 'lines_frozen — order not in en_revision',
  })
  async patchLine(
    @Param('folio') folio: string,
    @Param('lineId', ParseUuidParamPipe) lineId: string,
    @Body() dto: UpdateOrderLineDto,
    @Request() req: any,
  ): Promise<OrderDto> {
    const actor = await resolveMaterialsActor(this.prisma, req);
    return this.ordersService.patchLine(folio, lineId, dto, actor);
  }

  // ---------------------------------------------------------------------------
  // POST /api/v1/materials/orders/:folio/approve
  // REQ-ORD-007, REQ-ORD-008, REQ-INV-004, SC-03, SC-04, SC-07, SC-18
  // MUST be declared BEFORE GET :folio (static segment :folio/approve takes priority)
  // ---------------------------------------------------------------------------

  @Post(':folio/approve')
  @RequirePermissions(MATERIALS_APPROVE)
  @HttpCode(200)
  @ApiOperation({
    summary: 'Approve order — allocate folio, decrement stock, snapshot config',
  })
  @ApiParam({
    name: 'folio',
    type: String,
    description: 'Order folio_referencia or UUID',
  })
  @ApiResponse({ status: 200, type: OrderDto })
  @ApiResponse({ status: 404, description: 'Order not found' })
  @ApiResponse({
    status: 403,
    description: 'MATERIALS_SUPERVISE_ONLY (union / division)',
  })
  @ApiResponse({ status: 409, description: 'Insufficient stock' })
  @ApiResponse({
    status: 422,
    description:
      'state_machine_violation, unresolved_lines or MATERIALS_COLLECTION_ACCOUNT_MISSING',
  })
  async approve(
    @Param('folio') folio: string,
    @Request() req: any,
  ): Promise<OrderDto> {
    const actor = await resolveMaterialsActor(this.prisma, req);
    return this.ordersService.approve(folio, actor);
  }

  // ---------------------------------------------------------------------------
  // POST /api/v1/materials/orders/:folio/cancel
  // REQ-ORD-010, REQ-INV-005, SC-08, SC-09
  // MUST be declared BEFORE GET :folio
  // ---------------------------------------------------------------------------

  @Post(':folio/cancel')
  @RequirePermissions(MATERIALS_READ)
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Cancel order — allowed from en_revision (own or campo), aprobada, pagada (campo only)',
  })
  @ApiParam({
    name: 'folio',
    type: String,
    description: 'Order folio_referencia or UUID',
  })
  @ApiResponse({ status: 200, type: OrderDto })
  @ApiResponse({
    status: 400,
    description:
      'MATERIALS_CANCEL_REASON_TOO_SHORT — operators need at least 10 characters',
  })
  @ApiResponse({
    status: 403,
    description:
      'cancel_forbidden (club on an approved order) or MATERIALS_SUPERVISE_ONLY',
  })
  @ApiResponse({ status: 404, description: 'Order not found' })
  @ApiResponse({
    status: 422,
    description: 'state_machine_violation — order in terminal state',
  })
  async cancel(
    @Param('folio') folio: string,
    @Body() dto: CancelOrderDto,
    @Request() req: any,
  ): Promise<OrderDto> {
    const actor = await resolveMaterialsActor(this.prisma, req);
    return this.ordersService.cancel(folio, dto, actor);
  }

  // ---------------------------------------------------------------------------
  // POST /api/v1/materials/orders/:folio/deliver
  // REQ-ORD-011 — terminal transition pagada → entregada
  // MUST be declared BEFORE GET :folio
  // ---------------------------------------------------------------------------

  @Post(':folio/deliver')
  @RequirePermissions(MATERIALS_DELIVER)
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Mark order as delivered — terminal transition (pagada → entregada)',
  })
  @ApiParam({
    name: 'folio',
    type: String,
    description: 'Order folio_referencia or UUID',
  })
  @ApiResponse({ status: 200, type: OrderDto })
  @ApiResponse({
    status: 403,
    description: 'MATERIALS_SUPERVISE_ONLY (union / division)',
  })
  @ApiResponse({ status: 404, description: 'Order not found' })
  @ApiResponse({
    status: 422,
    description: 'state_machine_violation — order not in pagada',
  })
  async deliver(
    @Param('folio') folio: string,
    @Request() req: any,
  ): Promise<OrderDto> {
    const actor = await resolveMaterialsActor(this.prisma, req);
    return this.ordersService.deliver(folio, actor);
  }

  // ---------------------------------------------------------------------------
  // POST /api/v1/materials/orders/:folio/refund-done
  // D5 — the refund of a cancelled paid order was made outside the system.
  // MUST be declared BEFORE GET :folio
  // ---------------------------------------------------------------------------

  @Post(':folio/refund-done')
  @RequirePermissions(MATERIALS_APPROVE)
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Mark the refund of a cancelled paid order as done (records who and when)',
  })
  @ApiParam({
    name: 'folio',
    type: String,
    description: 'Order UUID (preferred) or folio_referencia',
  })
  @ApiResponse({ status: 200, type: OrderDto })
  @ApiResponse({
    status: 403,
    description: 'MATERIALS_SUPERVISE_ONLY (union / division)',
  })
  @ApiResponse({ status: 404, description: 'Order not found' })
  @ApiResponse({
    status: 422,
    description: 'MATERIALS_REFUND_NOT_PENDING',
  })
  async refundDone(
    @Param('folio') folio: string,
    @Request() req: any,
  ): Promise<OrderDto> {
    const actor = await resolveMaterialsActor(this.prisma, req);
    return this.ordersService.refundDone(folio, actor);
  }

  // ---------------------------------------------------------------------------
  // GET /api/v1/materials/orders/:folio
  // MUST be LAST (param route) — static routes above must be declared first
  // REQ-ORD-003, SC-11
  // ---------------------------------------------------------------------------

  @Get(':folio')
  @RequirePermissions(MATERIALS_READ)
  @ApiOperation({ summary: 'Get full order detail by folio' })
  @ApiParam({ name: 'folio', type: String })
  @ApiResponse({ status: 200, type: OrderDto })
  @ApiResponse({
    status: 404,
    description:
      'Order not found, not of your section (club) or outside your territory (panel)',
  })
  @ApiResponse({
    status: 409,
    description: 'MATERIALS_ORDER_FOLIO_AMBIGUOUS — use the order UUID',
  })
  async getByFolio(
    @Param('folio') folio: string,
    @Request() req: any,
  ): Promise<OrderDto> {
    const actor = await resolveMaterialsActor(this.prisma, req);
    return this.ordersService.getByFolio(folio, actor);
  }
}
