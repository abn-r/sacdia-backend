import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AppForbiddenException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import {
  assertPanelActor,
  type MaterialsActor,
} from '../shared/materials-actor';
import type { CategoryActor } from './category-actor';
import type { CreateCategoryDto } from './dto/create-category.dto';
import type { UpdateCategoryDto } from './dto/update-category.dto';
import type { CategoryAdminDto } from './dto/category.dto';

@Injectable()
export class CategoriesService {
  private readonly logger = new Logger(CategoriesService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ---------------------------------------------------------------------------
  // LIST — admin view; includes inactive + product_count
  // ---------------------------------------------------------------------------

  /**
   * Three queries whatever the number of categories: the categories, one
   * groupBy (category × field) and the names of the fields that use them.
   * Categories are shared by every field, so `used_by` is not cut by reach.
   */
  async list(who: CategoryActor): Promise<CategoryAdminDto[]> {
    const { actor } = who;
    assertPanelActor(actor);

    const [rows, groups] = await Promise.all([
      this.prisma.materialCategory.findMany({
        orderBy: [{ sort_order: 'asc' }, { label: 'asc' }],
        include: {
          _count: { select: { products: true } },
        },
      }),
      this.prisma.materialProduct.groupBy({
        by: ['material_category_id', 'local_field_id'],
        _count: { _all: true },
      }),
    ]);

    const fieldIds = [...new Set(groups.map((g) => g.local_field_id))];
    const fields =
      fieldIds.length === 0
        ? []
        : await this.prisma.local_fields.findMany({
            where: { local_field_id: { in: fieldIds } },
            select: { local_field_id: true, name: true },
            orderBy: { name: 'asc' },
          });
    const fieldName = new Map(fields.map((f) => [f.local_field_id, f.name]));

    const usage = new Map<string, Map<number, number>>();
    for (const g of groups) {
      const byField = usage.get(g.material_category_id) ?? new Map();
      byField.set(g.local_field_id, g._count._all);
      usage.set(g.material_category_id, byField);
    }

    // `products_in_my_field` only makes sense when the reach is ONE field.
    const reach = actor.readLocalFieldIds;
    const single = reach !== 'all' && reach.length === 1 ? reach[0] : null;
    const own = actor.operateLocalFieldId;

    return rows.map((r) => {
      const byField = usage.get(r.id) ?? new Map<number, number>();
      const usedBy = [...byField.keys()]
        .map((id) => ({ local_field_id: id, name: fieldName.get(id) ?? '' }))
        .sort((a, b) => a.name.localeCompare(b.name));
      // Same rule as assertCanWrite, so the panel never offers a 403.
      const foreign = [...byField.keys()].some((id) => id !== own);
      const canEdit = actor.mode === 'operate' && (who.isAdmin || !foreign);
      return {
        ...this.mapRow(r),
        used_by: usedBy,
        can_edit: canEdit,
        ...(single !== null
          ? { products_in_my_field: byField.get(single) ?? 0 }
          : {}),
      };
    });
  }

  /** Creating is for operators (any operating tier); supervisors read only. */
  private assertOperator(actor: MaterialsActor): void {
    if (actor.mode === 'club') {
      throw new AppForbiddenException(ErrorCode.MATERIALS_PANEL_SCOPE_REQUIRED);
    }
    if (actor.mode === 'supervise') {
      throw new AppForbiddenException(ErrorCode.MATERIALS_SUPERVISE_ONLY);
    }
  }

  /**
   * G4. Only operators write (an admin anchored to a union or a division
   * supervises, like everywhere else in Materiales). Operating admin roles
   * edit any category. A field operator edits or deactivates a category only
   * when every product that uses it belongs to its own field.
   */
  private async assertCanWrite(id: string, who: CategoryActor): Promise<void> {
    this.assertOperator(who.actor);
    if (who.isAdmin) return;
    const own = who.actor.operateLocalFieldId;
    const foreign = await this.prisma.materialProduct.findFirst({
      where: {
        material_category_id: id,
        ...(own !== null ? { local_field_id: { not: own } } : {}),
      },
      select: { id: true },
    });
    if (foreign) {
      throw new AppForbiddenException(ErrorCode.MATERIALS_CATEGORY_SHARED);
    }
  }

  // ---------------------------------------------------------------------------
  // CREATE
  // ---------------------------------------------------------------------------

  async create(
    dto: CreateCategoryDto,
    actor: MaterialsActor,
  ): Promise<CategoryAdminDto> {
    this.assertOperator(actor);
    try {
      const row = await this.prisma.materialCategory.create({
        data: {
          slug: dto.slug,
          label: dto.label,
          icon: dto.icon ?? null,
          sort_order: dto.sort_order ?? 0,
          active: dto.active ?? true,
        },
        include: { _count: { select: { products: true } } },
      });
      return this.mapRow(row);
    } catch (err: unknown) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        throw new ConflictException({ code: 'slug_duplicate', slug: dto.slug });
      }
      throw err;
    }
  }

  // ---------------------------------------------------------------------------
  // UPDATE
  // ---------------------------------------------------------------------------

  async update(
    id: string,
    dto: UpdateCategoryDto,
    who: CategoryActor,
  ): Promise<CategoryAdminDto> {
    const existing = await this.prisma.materialCategory.findUnique({
      where: { id },
    });
    if (!existing) {
      throw new NotFoundException({
        code: 'category_not_found',
        message: `Category ${id} not found`,
      });
    }
    await this.assertCanWrite(id, who);

    // Deactivation guard: block if there are active products referencing it.
    if (dto.active === false) {
      const inUse = await this.prisma.materialProduct.findFirst({
        where: { material_category_id: id, active: true },
        select: { id: true },
      });
      if (inUse) {
        throw new ConflictException({
          code: 'category_in_use',
          message:
            'Cannot deactivate a category that still has active products. Reassign or deactivate those products first.',
        });
      }
    }

    const data: Prisma.MaterialCategoryUncheckedUpdateInput = {};
    if (dto.label !== undefined) data.label = dto.label;
    if (dto.icon !== undefined) data.icon = dto.icon;
    if (dto.sort_order !== undefined) data.sort_order = dto.sort_order;
    if (dto.active !== undefined) data.active = dto.active;

    const updated = await this.prisma.materialCategory.update({
      where: { id },
      data,
      include: { _count: { select: { products: true } } },
    });

    this.logger.log({ event: 'category.updated', id });
    return this.mapRow(updated);
  }

  // ---------------------------------------------------------------------------
  // SOFT DELETE — sets active=false. Hard delete blocked if any product
  // references the category (Restrict FK).
  // ---------------------------------------------------------------------------

  async softDelete(
    id: string,
    who: CategoryActor,
  ): Promise<{ id: string; active: false }> {
    const existing = await this.prisma.materialCategory.findUnique({
      where: { id },
      include: { _count: { select: { products: true } } },
    });
    if (!existing) {
      throw new NotFoundException({
        code: 'category_not_found',
        message: `Category ${id} not found`,
      });
    }
    await this.assertCanWrite(id, who);

    if (existing._count.products > 0) {
      throw new ConflictException({
        code: 'category_in_use',
        product_count: existing._count.products,
        message:
          'Cannot delete a category that has products. Reassign products first.',
      });
    }

    await this.prisma.materialCategory.update({
      where: { id },
      data: { active: false },
    });

    this.logger.log({ event: 'category.deleted', id });
    return { id, active: false };
  }

  // ---------------------------------------------------------------------------
  // PRIVATE MAPPER
  // ---------------------------------------------------------------------------

  private mapRow(row: {
    id: string;
    slug: string;
    label: string;
    icon: string | null;
    sort_order: number;
    active: boolean;
    created_at: Date;
    updated_at: Date;
    _count: { products: number };
  }): CategoryAdminDto {
    return {
      id: row.id,
      slug: row.slug,
      label: row.label,
      icon: row.icon,
      sort_order: row.sort_order,
      active: row.active,
      product_count: row._count.products,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }
}
