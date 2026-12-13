import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { escapeLikeWildcards } from '../../common/utils/escape-like';
import {
  AppForbiddenException,
  AppUnprocessableEntityException,
} from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import {
  assertCanOperate,
  assertPanelActor,
  type MaterialsActor,
} from '../shared/materials-actor';
import { MATERIALS_LOW_STOCK_MAX, stockStateOf } from './stock-state';
import type { AdjustStockDto } from './dto/adjust-stock.dto';
import type { ListInventoryQueryDto } from './dto/list-inventory.query.dto';
import type { CreateProductDto } from './dto/create-product.dto';
import type { UpdateProductDto } from './dto/update-product.dto';
import type { UpdateVariantStockDto } from './dto/update-variant-stock.dto';
import type {
  InventoryCategoryCountDto,
  InventoryProductDto,
  PaginatedInventoryProductDto,
  VariantStockUpdateResponseDto,
} from './dto/inventory-product.dto';

// Non-terminal order states: stock has been (or is about to be) decremented.
// Cast to string[] so Prisma accepts them in { in: [...] } enum filter without
// needing the generated $Enums namespace (which may not be pre-compiled locally).
const OPEN_ORDER_ESTADOS: string[] = ['en_revision', 'aprobada', 'pagada'];

/** Relations every product response carries (list, detail, mutations). */
const PRODUCT_INCLUDE = {
  category: { select: { id: true, slug: true, label: true } },
  club_type: { select: { club_type_id: true, name: true } },
  local_field: { select: { local_field_id: true, name: true } },
  variants: {
    include: {
      options: { select: { id: true, label: true, stock: true } },
    },
  },
  _count: { select: { variants: true } },
} as const;

type StockDelegate = {
  update(args: unknown): Promise<unknown>;
  updateMany(args: unknown): Promise<{ count: number }>;
};

@Injectable()
export class InventoryService {
  private readonly logger = new Logger(InventoryService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ---------------------------------------------------------------------------
  // LIST — C1 (REQ-INV-001)
  // Panel only. Rows limited to the reach of the actor; `local_field_id`
  // narrows inside it. Fixed number of queries whatever the page size.
  // ---------------------------------------------------------------------------

  async list(
    query: ListInventoryQueryDto,
    actor: MaterialsActor,
  ): Promise<PaginatedInventoryProductDto> {
    assertPanelActor(actor);

    const reach = this.resolveReach(actor, query.local_field_id);
    const oneField = reach !== 'all' && reach.length === 1;
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(
      oneField ? 500 : 100,
      Math.max(1, query.pageSize ?? 20),
    );
    const skip = (page - 1) * pageSize;

    // Everything but the stock bucket: the counters ignore `stock`.
    const baseWhere: Prisma.MaterialProductWhereInput = {};
    if (reach !== 'all') baseWhere.local_field_id = { in: reach };
    if (query.cat) baseWhere.material_category_id = query.cat;
    if (query.club_type_id !== undefined) {
      baseWhere.club_type_id = query.club_type_id;
    }
    if (query.active === 'true') baseWhere.active = true;
    if (query.active === 'false') baseWhere.active = false;
    if (query.q) {
      const q = escapeLikeWildcards(query.q);
      baseWhere.OR = [
        { title: { contains: q, mode: Prisma.QueryMode.insensitive } },
        { sku: { contains: q, mode: Prisma.QueryMode.insensitive } },
      ];
    }
    const where: Prisma.MaterialProductWhereInput = query.stock
      ? { ...baseWhere, stock: this.stockWhere(query.stock) }
      : baseWhere;

    const countsPromise = this.loadCounts(baseWhere);

    let rows: Array<Parameters<InventoryService['mapProduct']>[0]>;
    let total: number;
    if (query.sort === 'catalog') {
      // The stock bucket order cannot be expressed in `orderBy`: sort the
      // light rows in memory and load the page by id.
      const light = await this.prisma.materialProduct.findMany({
        where,
        select: {
          id: true,
          title: true,
          stock: true,
          category: { select: { sort_order: true, label: true } },
        },
      });
      light.sort((a, b) => this.compareCatalog(a, b));
      total = light.length;
      const pageIds = light.slice(skip, skip + pageSize).map((r) => r.id);
      const pageRows =
        pageIds.length === 0
          ? []
          : await this.prisma.materialProduct.findMany({
              where: { id: { in: pageIds } },
              include: PRODUCT_INCLUDE,
            });
      const position = new Map(pageIds.map((id, i) => [id, i]));
      rows = pageRows.sort(
        (a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0),
      );
    } else {
      const [found, count] = await Promise.all([
        this.prisma.materialProduct.findMany({
          where,
          skip,
          take: pageSize,
          orderBy: [{ title: 'asc' }, { id: 'asc' }],
          include: PRODUCT_INCLUDE,
        }),
        this.prisma.materialProduct.count({ where }),
      ]);
      rows = found;
      total = count;
    }

    return {
      data: rows.map((r) => this.mapProduct(r)),
      counts: await countsPromise,
      viewer: {
        can_operate: actor.mode === 'operate',
        multi_field: !oneField,
      },
      total,
      page,
      pageSize,
    };
  }

  /** Reach of the request: the actor's fields, narrowed by `requested`. */
  private resolveReach(
    actor: MaterialsActor,
    requested: number | undefined,
  ): number[] | 'all' {
    const reach = actor.readLocalFieldIds;
    if (requested === undefined) return reach;
    if (reach !== 'all' && !reach.includes(requested)) {
      throw new ForbiddenException({
        code: 'local_field_scope_violation',
        message: 'That local_field is outside your territory.',
      });
    }
    return [requested];
  }

  private stockWhere(
    bucket: 'agotado' | 'pocas' | 'disponible',
  ): Prisma.IntFilter {
    if (bucket === 'agotado') return { equals: 0 };
    if (bucket === 'pocas') return { gte: 1, lte: MATERIALS_LOW_STOCK_MAX };
    return { gt: MATERIALS_LOW_STOCK_MAX };
  }

  /** category sort_order, category label, agotado, pocas, rest, title. */
  private compareCatalog(
    a: {
      id: string;
      title: string;
      stock: number;
      category: { sort_order: number; label: string };
    },
    b: typeof a,
  ): number {
    const rank = (stock: number) =>
      stockStateOf(stock) === 'agotado'
        ? 0
        : stockStateOf(stock) === 'pocas'
          ? 1
          : 2;
    return (
      a.category.sort_order - b.category.sort_order ||
      a.category.label.localeCompare(b.category.label) ||
      rank(a.stock) - rank(b.stock) ||
      a.title.localeCompare(b.title) ||
      a.id.localeCompare(b.id)
    );
  }

  /**
   * Counters over the filters except `stock`: three `groupBy` by category
   * (all / agotados / pocas) plus one lookup of the category names.
   */
  private async loadCounts(baseWhere: Prisma.MaterialProductWhereInput) {
    const [all, soldOut, low] = await Promise.all([
      this.prisma.materialProduct.groupBy({
        by: ['material_category_id'],
        where: baseWhere,
        _count: { _all: true },
      }),
      this.prisma.materialProduct.groupBy({
        by: ['material_category_id'],
        where: { ...baseWhere, stock: this.stockWhere('agotado') },
        _count: { _all: true },
      }),
      this.prisma.materialProduct.groupBy({
        by: ['material_category_id'],
        where: { ...baseWhere, stock: this.stockWhere('pocas') },
        _count: { _all: true },
      }),
    ]);

    const categories =
      all.length === 0
        ? []
        : await this.prisma.materialCategory.findMany({
            where: { id: { in: all.map((g) => g.material_category_id) } },
            select: { id: true, slug: true, label: true, sort_order: true },
          });
    const countOf = (
      groups: Array<{
        material_category_id: string;
        _count: { _all: number };
      }>,
      id: string,
    ) => groups.find((g) => g.material_category_id === id)?._count._all ?? 0;

    const by_category: InventoryCategoryCountDto[] = categories
      .map((c) => ({
        id: c.id,
        label: c.label,
        slug: c.slug,
        sort_order: c.sort_order,
        products: countOf(all, c.id),
        agotados: countOf(soldOut, c.id),
        pocas: countOf(low, c.id),
      }))
      .sort(
        (a, b) => a.sort_order - b.sort_order || a.label.localeCompare(b.label),
      );

    return {
      total: by_category.reduce((n, c) => n + c.products, 0),
      agotados: by_category.reduce((n, c) => n + c.agotados, 0),
      pocas: by_category.reduce((n, c) => n + c.pocas, 0),
      by_category,
    };
  }

  // ---------------------------------------------------------------------------
  // DETAIL — C2. Panel only; a product outside the reach answers 404.
  // ---------------------------------------------------------------------------

  async getById(
    id: string,
    actor: MaterialsActor,
  ): Promise<InventoryProductDto> {
    assertPanelActor(actor);
    const product = await this.prisma.materialProduct.findUnique({
      where: { id },
      include: PRODUCT_INCLUDE,
    });
    const reach = actor.readLocalFieldIds;
    if (
      !product ||
      (reach !== 'all' && !reach.includes(product.local_field_id))
    ) {
      throw new NotFoundException('Product not found');
    }
    return this.mapProduct(product);
  }

  // ---------------------------------------------------------------------------
  // CREATE — C3 (REQ-INV-002)
  // Operators create in their own field; super-admin names the field.
  // Validates category + club_type exist. SKU uniqueness via DB constraint → 409.
  // ---------------------------------------------------------------------------

  /** Target field of a create: own field for operators, explicit for `all`. */
  resolveCreateField(
    actor: MaterialsActor,
    requested: number | undefined,
  ): number {
    if (actor.mode === 'supervise') {
      throw new AppForbiddenException(ErrorCode.MATERIALS_SUPERVISE_ONLY);
    }
    if (actor.mode === 'club') {
      throw new AppForbiddenException(ErrorCode.MATERIALS_PANEL_SCOPE_REQUIRED);
    }
    if (actor.tier.level === 'all') {
      if (requested === undefined) {
        throw new BadRequestException({
          code: 'local_field_id_required',
          message:
            'local_field_id is required for this action when called by an unscoped admin.',
        });
      }
      return requested;
    }
    const own = actor.operateLocalFieldId as number;
    if (requested !== undefined && requested !== own) {
      throw new ForbiddenException({
        code: 'local_field_scope_violation',
        message: 'You may only operate within your own local_field.',
      });
    }
    return own;
  }

  async create(
    dto: CreateProductDto,
    actor: MaterialsActor,
    requestedLocalFieldId?: number,
  ): Promise<InventoryProductDto> {
    const localFieldId = this.resolveCreateField(actor, requestedLocalFieldId);
    assertCanOperate(actor, localFieldId);

    // Validate local_field exists (FK would catch it but we want a clean 400)
    const lf = await this.prisma.local_fields.findUnique({
      where: { local_field_id: localFieldId },
      select: { local_field_id: true },
    });
    if (!lf) {
      throw new BadRequestException({
        code: 'local_field_not_found',
        message: `Local field ${localFieldId} not found`,
      });
    }

    // Validate category exists
    const category = await this.prisma.materialCategory.findUnique({
      where: { id: dto.material_category_id },
    });
    if (!category) {
      throw new BadRequestException('material_category_id not found');
    }

    // Validate club_type exists
    const clubType = await this.prisma.club_types.findUnique({
      where: { club_type_id: dto.club_type_id },
    });
    if (!clubType) {
      throw new BadRequestException('club_type_id not found');
    }

    try {
      const product = await this.prisma.materialProduct.create({
        data: {
          local_field_id: localFieldId,
          sku: dto.sku,
          title: dto.title,
          material_category_id: dto.material_category_id,
          club_type_id: dto.club_type_id,
          price_centavos: dto.price_centavos,
          description: dto.description,
          stock: dto.stock ?? 0,
          active: dto.active ?? true,
        },
        include: PRODUCT_INCLUDE,
      });

      this.logger.log(`Created product id=${product.id} sku=${product.sku}`);
      return this.mapProduct(product);
    } catch (err: unknown) {
      // Prisma unique constraint violation (sku unique index)
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        throw new ConflictException({ code: 'sku_duplicate', sku: dto.sku });
      }
      throw err;
    }
  }

  // ---------------------------------------------------------------------------
  // Scope of every write on an existing product (G3): the product's field must
  // be one the actor operates. Other field → 404, supervisor → 403, club → 403.
  // ---------------------------------------------------------------------------

  private async loadForOperate(id: string, actor: MaterialsActor) {
    const product = await this.prisma.materialProduct.findUnique({
      where: { id },
      select: {
        id: true,
        local_field_id: true,
        _count: { select: { variants: true } },
      },
    });
    if (!product) {
      throw new NotFoundException('Product not found');
    }
    assertCanOperate(actor, product.local_field_id);
    return product;
  }

  // ---------------------------------------------------------------------------
  // UPDATE — C4 (REQ-INV-003)
  // Partial patch. If active=false, check for open orders → 409 has_open_orders.
  // Price change does NOT retroactively modify existing order line snapshots.
  // ---------------------------------------------------------------------------

  async update(
    id: string,
    dto: UpdateProductDto,
    actor: MaterialsActor,
  ): Promise<InventoryProductDto> {
    await this.loadForOperate(id, actor);
    return this.applyUpdate(id, dto);
  }

  private async applyUpdate(
    id: string,
    dto: UpdateProductDto,
  ): Promise<InventoryProductDto> {
    // If deactivating: check for open (non-terminal) orders
    if (dto.active === false) {
      const openLine = await this.prisma.materialOrderLine.findFirst({
        where: {
          product_id: id,
          order: {
            estado: { in: OPEN_ORDER_ESTADOS as any },
          },
        },
      });
      if (openLine) {
        throw new ConflictException({ code: 'has_open_orders' });
      }
    }

    const updated = await this.prisma.materialProduct.update({
      where: { id },
      data: {
        ...(dto.title !== undefined && { title: dto.title }),
        ...(dto.description !== undefined && { description: dto.description }),
        ...(dto.price_centavos !== undefined && {
          price_centavos: dto.price_centavos,
        }),
        ...(dto.stock !== undefined && { stock: dto.stock }),
        ...(dto.active !== undefined && { active: dto.active }),
      },
      include: PRODUCT_INCLUDE,
    });

    return this.mapProduct(updated);
  }

  // ---------------------------------------------------------------------------
  // SOFT DELETE — C5 (REQ-INV-003)
  // Same as update(id, { active: false }): same scope, same open-orders check.
  // Returns { id, active: false } per spec.
  // ---------------------------------------------------------------------------

  async softDelete(
    id: string,
    actor: MaterialsActor,
  ): Promise<{ id: string; active: false }> {
    await this.loadForOperate(id, actor);
    await this.applyUpdate(id, { active: false });
    return { id, active: false };
  }

  // ---------------------------------------------------------------------------
  // UPDATE VARIANT STOCK — C7 (REQ-INV-006, SC-17)
  // variantOptionId is the leaf material_variant_option.id.
  // Atomic: update option.stock → recompute product.stock = SUM(all options for this product).
  // ---------------------------------------------------------------------------

  async updateVariantStock(
    productId: string,
    variantOptionId: string,
    dto: UpdateVariantStockDto,
    actor: MaterialsActor,
  ): Promise<VariantStockUpdateResponseDto> {
    await this.loadForOperate(productId, actor);

    // Validate that the variant option exists AND belongs to this product
    // Path: material_variant_option.id → variant.product_id = productId
    const option = await this.prisma.materialVariantOption.findFirst({
      where: {
        id: variantOptionId,
        variant: { product_id: productId },
      },
      include: { variant: { select: { id: true, product_id: true } } },
    });

    if (!option) {
      throw new NotFoundException(
        'Variant option not found or does not belong to this product',
      );
    }

    if (dto.stock < 0) {
      // Already guarded by DTO @Min(0), but defensive check for programmatic calls
      throw new BadRequestException('stock must be >= 0');
    }

    // Atomic transaction: update option stock + recompute product.stock
    const [updatedOption, updatedProduct] = await this.prisma.$transaction(
      async (tx) => {
        // 1. Update the variant option's stock
        const newOption = await tx.materialVariantOption.update({
          where: { id: variantOptionId },
          data: { stock: dto.stock },
          select: { id: true, label: true, stock: true },
        });

        // 2. Recompute product.stock = SUM of all options across all variants for this product
        const aggregate = await tx.materialVariantOption.aggregate({
          where: {
            variant: { product_id: productId },
          },
          _sum: { stock: true },
        });

        const newProductStock = aggregate._sum.stock ?? 0;

        // 3. Update product row with new aggregate stock
        const newProduct = await tx.materialProduct.update({
          where: { id: productId },
          data: { stock: newProductStock },
          include: PRODUCT_INCLUDE,
        });

        return [newOption, newProduct] as const;
      },
    );

    this.logger.log(
      `Updated variant option id=${updatedOption.id} stock=${updatedOption.stock}; ` +
        `product id=${productId} aggregate stock=${updatedProduct.stock}`,
    );

    return {
      option: {
        id: updatedOption.id,
        label: updatedOption.label,
        stock: updatedOption.stock,
      },
      product: this.mapProduct(updatedProduct),
    };
  }

  // ---------------------------------------------------------------------------
  // ADJUST STOCK — C6
  // add / subtract / set, atomic, no history (D3). A product with variants
  // adjusts one option and its stock becomes the sum of its options.
  // ---------------------------------------------------------------------------

  async adjustStock(
    productId: string,
    dto: AdjustStockDto,
    actor: MaterialsActor,
  ): Promise<InventoryProductDto> {
    const product = await this.loadForOperate(productId, actor);

    if (dto.mode !== 'set' && dto.qty < 1) {
      throw new BadRequestException({
        code: 'stock_qty_invalid',
        message: 'qty must be at least 1 to add or subtract',
      });
    }

    const hasVariants = product._count.variants > 0;
    if (hasVariants && !dto.variant_option_id) {
      throw new AppUnprocessableEntityException(
        ErrorCode.MATERIALS_VARIANT_REQUIRED,
      );
    }

    if (dto.variant_option_id) {
      const option = await this.prisma.materialVariantOption.findFirst({
        where: {
          id: dto.variant_option_id,
          variant: { product_id: productId },
        },
        select: { id: true },
      });
      if (!option) {
        throw new NotFoundException(
          'Variant option not found or does not belong to this product',
        );
      }
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      if (dto.variant_option_id) {
        await this.applyAdjustment(
          tx.materialVariantOption,
          dto.variant_option_id,
          dto,
        );
        const aggregate = await tx.materialVariantOption.aggregate({
          where: { variant: { product_id: productId } },
          _sum: { stock: true },
        });
        await tx.materialProduct.update({
          where: { id: productId },
          data: { stock: aggregate._sum.stock ?? 0 },
        });
      } else {
        await this.applyAdjustment(tx.materialProduct, productId, dto);
      }
      return tx.materialProduct.findUniqueOrThrow({
        where: { id: productId },
        include: PRODUCT_INCLUDE,
      });
    });

    this.logger.log(
      `Adjusted stock product=${productId} mode=${dto.mode} qty=${dto.qty}` +
        (dto.variant_option_id ? ` option=${dto.variant_option_id}` : ''),
    );
    return this.mapProduct(updated);
  }

  private async applyAdjustment(
    delegate: StockDelegate,
    id: string,
    dto: AdjustStockDto,
  ): Promise<void> {
    if (dto.mode === 'add') {
      await delegate.update({
        where: { id },
        data: { stock: { increment: dto.qty } },
      });
      return;
    }
    if (dto.mode === 'set') {
      await delegate.update({ where: { id }, data: { stock: dto.qty } });
      return;
    }
    // subtract: the guard in the WHERE keeps the stock from going below 0.
    const result = await delegate.updateMany({
      where: { id, stock: { gte: dto.qty } },
      data: { stock: { decrement: dto.qty } },
    });
    if (result.count === 0) {
      throw new AppUnprocessableEntityException(
        ErrorCode.MATERIALS_STOCK_NEGATIVE,
      );
    }
  }

  // ---------------------------------------------------------------------------
  // PRIVATE MAPPER
  // ---------------------------------------------------------------------------

  private mapProduct(product: {
    id: string;
    local_field_id: number;
    sku: string;
    title: string;
    description: string | null;
    price_centavos: number;
    stock: number;
    active: boolean;
    category: { id: string; slug: string; label: string };
    club_type: { club_type_id: number; name: string | null };
    local_field: { local_field_id: number; name: string };
    variants: Array<{
      type: string;
      options: Array<{ id: string; label: string; stock: number }>;
    }>;
    _count: { variants: number };
  }): InventoryProductDto {
    const variant = product.variants[0] ?? null;

    return {
      id: product.id,
      local_field_id: product.local_field_id,
      sku: product.sku,
      title: product.title,
      description: product.description,
      cat: {
        id: product.category.id,
        slug: product.category.slug,
        label: product.category.label,
      },
      programa: {
        id: product.club_type.club_type_id,
        label: product.club_type.name ?? '',
      },
      price_centavos: product.price_centavos,
      stock: product.stock,
      active: product.active,
      stock_state: stockStateOf(product.stock),
      local_field: {
        local_field_id: product.local_field.local_field_id,
        name: product.local_field.name,
      },
      variant_count: product._count.variants,
      variants: variant
        ? {
            type: variant.type,
            options: variant.options.map((o) => ({
              id: o.id,
              label: o.label,
              stock: o.stock,
            })),
          }
        : null,
    };
  }
}
