import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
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
  ApiQuery,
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
  MATERIALS_MANAGE_INVENTORY,
  MATERIALS_READ,
} from '../shared/permissions';
import { resolveMaterialsActor } from '../shared/materials-actor';
import { InventoryService } from './inventory.service';
import { ListInventoryQueryDto } from './dto/list-inventory.query.dto';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { AdjustStockDto } from './dto/adjust-stock.dto';
import { UpdateVariantStockDto } from './dto/update-variant-stock.dto';
import {
  InventoryProductDto,
  PaginatedInventoryProductDto,
  VariantStockUpdateResponseDto,
} from './dto/inventory-product.dto';

@ApiTags('Materials — Inventory')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@AuthorizationResource({ type: 'active_assignment' })
@Controller('materials/inventory')
export class InventoryController {
  constructor(
    private readonly inventoryService: InventoryService,
    private readonly prisma: PrismaService,
  ) {}

  // ---------------------------------------------------------------------------
  // GET /materials/inventory
  // C1 — panel only; rows limited to the actor's reach, `local_field_id` narrows.
  // ---------------------------------------------------------------------------

  @Get()
  @RequirePermissions(MATERIALS_READ)
  @ApiOperation({
    summary:
      'List products in the actor reach with counters (panel only; includes inactive unless ?active=true)',
  })
  @ApiResponse({ status: 200, type: PaginatedInventoryProductDto })
  @ApiResponse({
    status: 403,
    description:
      'MATERIALS_PANEL_SCOPE_REQUIRED (club caller), ADMIN_USER_SCOPE_MISSING or local_field_scope_violation',
  })
  async list(
    @Query() query: ListInventoryQueryDto,
    @Request() req: any,
  ): Promise<PaginatedInventoryProductDto> {
    const actor = await resolveMaterialsActor(this.prisma, req);
    return this.inventoryService.list(query, actor);
  }

  // ---------------------------------------------------------------------------
  // GET /materials/inventory/:id
  // C2 — product detail. Single-segment GET: no clash with the POST/PATCH
  // routes below (different verbs, `:id/stock` and `:id/variants/...` are longer).
  // ---------------------------------------------------------------------------

  @Get(':id')
  @RequirePermissions(MATERIALS_READ)
  @ApiOperation({ summary: 'Get one product (panel only, inside the reach)' })
  @ApiParam({ name: 'id', type: String })
  @ApiResponse({ status: 200, type: InventoryProductDto })
  @ApiResponse({
    status: 403,
    description: 'MATERIALS_PANEL_SCOPE_REQUIRED (club caller)',
  })
  @ApiResponse({
    status: 404,
    description: 'Product not found or out of reach',
  })
  async getById(
    @Param('id', ParseUuidParamPipe) id: string,
    @Request() req: any,
  ): Promise<InventoryProductDto> {
    const actor = await resolveMaterialsActor(this.prisma, req);
    return this.inventoryService.getById(id, actor);
  }

  // ---------------------------------------------------------------------------
  // POST /materials/inventory
  // C3 — create product. Operators create in their own field; super-admin
  // names the field with ?local_field_id=N.
  // ---------------------------------------------------------------------------

  @Post()
  @RequirePermissions(MATERIALS_MANAGE_INVENTORY)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      "Create a product in the caller's local_field (super-admin passes ?local_field_id=N)",
  })
  @ApiQuery({
    name: 'local_field_id',
    required: false,
    type: Number,
    description:
      'Required for super-admin. Must match the own field for field operators.',
  })
  @ApiResponse({ status: 201, type: InventoryProductDto })
  @ApiResponse({ status: 400, description: 'Invalid category or club_type' })
  @ApiResponse({
    status: 403,
    description: 'MATERIALS_SUPERVISE_ONLY (union / division)',
  })
  @ApiResponse({ status: 409, description: 'SKU already exists in this LF' })
  async create(
    @Body() dto: CreateProductDto,
    @Request() req: any,
    @Query('local_field_id') localFieldIdParam?: string,
  ): Promise<InventoryProductDto> {
    const actor = await resolveMaterialsActor(this.prisma, req);
    const parsed =
      localFieldIdParam !== undefined ? parseInt(localFieldIdParam, 10) : NaN;
    return this.inventoryService.create(
      dto,
      actor,
      Number.isFinite(parsed) ? parsed : undefined,
    );
  }

  // ---------------------------------------------------------------------------
  // PATCH /materials/inventory/:id
  // C4 — partial update (title, description, price, stock, active)
  // ---------------------------------------------------------------------------

  @Patch(':id')
  @RequirePermissions(MATERIALS_MANAGE_INVENTORY)
  @ApiOperation({ summary: 'Partially update a product (own field only)' })
  @ApiParam({ name: 'id', type: String })
  @ApiResponse({ status: 200, type: InventoryProductDto })
  @ApiResponse({
    status: 403,
    description: 'MATERIALS_SUPERVISE_ONLY (union / division)',
  })
  @ApiResponse({
    status: 404,
    description: 'Product not found or of another field',
  })
  @ApiResponse({
    status: 409,
    description: 'Product has open orders (when deactivating)',
  })
  async update(
    @Param('id', ParseUuidParamPipe) id: string,
    @Body() dto: UpdateProductDto,
    @Request() req: any,
  ): Promise<InventoryProductDto> {
    const actor = await resolveMaterialsActor(this.prisma, req);
    return this.inventoryService.update(id, dto, actor);
  }

  // ---------------------------------------------------------------------------
  // DELETE /materials/inventory/:id
  // C5 — soft-delete: sets active=false
  // ---------------------------------------------------------------------------

  @Delete(':id')
  @RequirePermissions(MATERIALS_MANAGE_INVENTORY)
  @ApiOperation({ summary: 'Soft-delete a product (sets active=false)' })
  @ApiParam({ name: 'id', type: String })
  @ApiResponse({
    status: 200,
    schema: {
      properties: {
        id: { type: 'string' },
        active: { type: 'boolean', example: false },
      },
    },
  })
  @ApiResponse({
    status: 403,
    description: 'MATERIALS_SUPERVISE_ONLY (union / division)',
  })
  @ApiResponse({
    status: 404,
    description: 'Product not found or of another field',
  })
  @ApiResponse({ status: 409, description: 'Product has open order lines' })
  async softDelete(
    @Param('id', ParseUuidParamPipe) id: string,
    @Request() req: any,
  ): Promise<{ id: string; active: false }> {
    const actor = await resolveMaterialsActor(this.prisma, req);
    return this.inventoryService.softDelete(id, actor);
  }

  // ---------------------------------------------------------------------------
  // POST /materials/inventory/:id/stock
  // C6 — add / subtract / set stock, atomic, no history kept (D3)
  // ---------------------------------------------------------------------------

  @Post(':id/stock')
  @RequirePermissions(MATERIALS_MANAGE_INVENTORY)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Adjust stock (add, subtract or set). Products with variants adjust one option.',
  })
  @ApiParam({ name: 'id', description: 'Product UUID', type: String })
  @ApiResponse({ status: 200, type: InventoryProductDto })
  @ApiResponse({
    status: 403,
    description: 'MATERIALS_SUPERVISE_ONLY (union / division)',
  })
  @ApiResponse({
    status: 404,
    description: 'Product not found, of another field, or option not of it',
  })
  @ApiResponse({
    status: 422,
    description:
      'MATERIALS_STOCK_NEGATIVE or MATERIALS_VARIANT_REQUIRED (variants without variant_option_id)',
  })
  async adjustStock(
    @Param('id', ParseUuidParamPipe) id: string,
    @Body() dto: AdjustStockDto,
    @Request() req: any,
  ): Promise<InventoryProductDto> {
    const actor = await resolveMaterialsActor(this.prisma, req);
    return this.inventoryService.adjustStock(id, dto, actor);
  }

  // ---------------------------------------------------------------------------
  // PATCH /materials/inventory/:id/variants/:variantId
  // REQ-INV-006, SC-17 — update variant option stock; recomputes parent product.stock
  // :variantId is the material_variant_option.id (leaf node)
  // ---------------------------------------------------------------------------

  @Patch(':id/variants/:variantId')
  @RequirePermissions(MATERIALS_MANAGE_INVENTORY)
  @ApiOperation({
    summary:
      'Update stock for a specific variant option; recomputes product total stock',
  })
  @ApiParam({ name: 'id', description: 'Product UUID', type: String })
  @ApiParam({
    name: 'variantId',
    description: 'MaterialVariantOption UUID (leaf ID)',
    type: String,
  })
  @ApiResponse({ status: 200, type: VariantStockUpdateResponseDto })
  @ApiResponse({ status: 400, description: 'stock < 0' })
  @ApiResponse({
    status: 404,
    description: 'Product or variant option not found',
  })
  async updateVariantStock(
    @Param('id', ParseUuidParamPipe) id: string,
    @Param('variantId', ParseUuidParamPipe) variantId: string,
    @Body() dto: UpdateVariantStockDto,
    @Request() req: any,
  ): Promise<VariantStockUpdateResponseDto> {
    const actor = await resolveMaterialsActor(this.prisma, req);
    return this.inventoryService.updateVariantStock(id, variantId, dto, actor);
  }
}
