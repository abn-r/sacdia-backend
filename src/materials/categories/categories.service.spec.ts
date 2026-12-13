import { ConflictException, NotFoundException } from '@nestjs/common';
import { CategoriesService } from './categories.service';
import type { CategoryActor } from './category-actor';
import { buildMaterialsActor } from '../shared/materials-actor';
import { ErrorCode } from '../../common/errors/error-codes';

const CAT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NOW = new Date('2026-12-01T10:00:00Z');

const fieldOperator = (lf = 9): CategoryActor => ({
  actor: buildMaterialsActor('op', { level: 'local_field', localFieldId: lf }),
  isAdmin: false,
});
// admin / assistant-admin anchored to a field operate that field
const adminOnField = (lf = 9): CategoryActor => ({
  actor: buildMaterialsActor('ad', { level: 'local_field', localFieldId: lf }),
  isAdmin: true,
});
const adminOnUnion = (): CategoryActor => ({
  actor: buildMaterialsActor('ad2', { level: 'union', unionId: 2 }, [9, 10]),
  isAdmin: true,
});
const superAdmin = (): CategoryActor => ({
  actor: buildMaterialsActor('sa', { level: 'all' }),
  isAdmin: true,
});
const supervisor = (): CategoryActor => ({
  actor: buildMaterialsActor('sv', { level: 'union', unionId: 2 }, [9, 10]),
  isAdmin: false,
});
const club = (): CategoryActor => ({
  actor: buildMaterialsActor('c', { level: 'open' }),
  isAdmin: false,
});

function categoryRow(over: Record<string, unknown> = {}) {
  return {
    id: CAT,
    slug: 'uniformes',
    label: 'Uniformes',
    icon: null,
    sort_order: 1,
    active: true,
    created_at: NOW,
    updated_at: NOW,
    _count: { products: 2 },
    ...over,
  };
}

function build() {
  const prisma = {
    materialCategory: {
      findMany: jest.fn().mockResolvedValue([categoryRow()]),
      findUnique: jest.fn().mockResolvedValue(categoryRow()),
      create: jest.fn().mockResolvedValue(categoryRow()),
      update: jest.fn().mockResolvedValue(categoryRow()),
    },
    materialProduct: {
      findFirst: jest.fn().mockResolvedValue(null),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    local_fields: {
      findMany: jest.fn().mockResolvedValue([
        { local_field_id: 9, name: 'Valle Alto' },
        { local_field_id: 10, name: 'Río Claro' },
      ]),
    },
  };
  return { prisma, service: new CategoriesService(prisma as never) };
}

describe('CategoriesService.list (C8)', () => {
  it('club → 403 MATERIALS_PANEL_SCOPE_REQUIRED', async () => {
    const { service, prisma } = build();
    await expect(service.list(club())).rejects.toMatchObject({
      code: ErrorCode.MATERIALS_PANEL_SCOPE_REQUIRED,
    });
    expect(prisma.materialCategory.findMany).not.toHaveBeenCalled();
  });

  it('adds products_in_my_field when the reach is one field', async () => {
    const { service, prisma } = build();
    prisma.materialProduct.groupBy.mockResolvedValue([
      { material_category_id: CAT, local_field_id: 9, _count: { _all: 2 } },
      { material_category_id: CAT, local_field_id: 10, _count: { _all: 5 } },
    ]);
    const rows = await service.list(fieldOperator(9));
    expect(rows[0].products_in_my_field).toBe(2);
  });

  it('0 products_in_my_field for a category the field does not use', async () => {
    const { service } = build();
    const rows = await service.list(fieldOperator(9));
    expect(rows[0].products_in_my_field).toBe(0);
  });

  it('omits products_in_my_field for a multi-field reach', async () => {
    const { service } = build();
    const rows = await service.list(supervisor());
    expect(rows[0]).not.toHaveProperty('products_in_my_field');
    const all = await service.list(superAdmin());
    expect(all[0]).not.toHaveProperty('products_in_my_field');
  });

  it('used_by lists every field that uses the category, by name', async () => {
    const { service, prisma } = build();
    prisma.materialProduct.groupBy.mockResolvedValue([
      { material_category_id: CAT, local_field_id: 9, _count: { _all: 2 } },
      { material_category_id: CAT, local_field_id: 10, _count: { _all: 5 } },
    ]);
    const rows = await service.list(supervisor());
    expect(rows[0].used_by).toEqual([
      { local_field_id: 10, name: 'Río Claro' },
      { local_field_id: 9, name: 'Valle Alto' },
    ]);
  });

  it('an unused category has an empty used_by and no field lookup', async () => {
    const { service, prisma } = build();
    const rows = await service.list(fieldOperator(9));
    expect(rows[0].used_by).toEqual([]);
    expect(prisma.local_fields.findMany).not.toHaveBeenCalled();
  });

  describe('can_edit mirrors the write rule', () => {
    const shared = [
      { material_category_id: CAT, local_field_id: 9, _count: { _all: 2 } },
      { material_category_id: CAT, local_field_id: 10, _count: { _all: 5 } },
    ];
    const ownOnly = [
      { material_category_id: CAT, local_field_id: 9, _count: { _all: 2 } },
    ];

    it.each([
      ['field operator, shared category', fieldOperator, shared, false],
      ['field operator, only its field', fieldOperator, ownOnly, true],
      ['field operator, unused', fieldOperator, [], true],
      ['admin anchored to a field, shared', adminOnField, shared, true],
      ['super-admin, shared', superAdmin, shared, true],
      ['admin anchored to a union', adminOnUnion, ownOnly, false],
      ['supervisor', supervisor, [], false],
    ])('%s', async (_n, make, groups, expected) => {
      const { service, prisma } = build();
      prisma.materialProduct.groupBy.mockResolvedValue(groups);
      const rows = await service.list(make());
      expect(rows[0].can_edit).toBe(expected);
    });
  });

  it('uses a fixed number of queries', async () => {
    const { service, prisma } = build();
    prisma.materialCategory.findMany.mockResolvedValue([
      categoryRow(),
      categoryRow({ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }),
    ]);
    prisma.materialProduct.groupBy.mockResolvedValue([
      { material_category_id: CAT, local_field_id: 9, _count: { _all: 1 } },
    ]);
    await service.list(supervisor());
    expect(prisma.materialCategory.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.materialProduct.groupBy).toHaveBeenCalledTimes(1);
    expect(prisma.local_fields.findMany).toHaveBeenCalledTimes(1);
  });
});

describe('CategoriesService.create (C9)', () => {
  const dto = { slug: 'x', label: 'X' };

  it('operators create', async () => {
    const { service, prisma } = build();
    await service.create(dto, fieldOperator().actor);
    expect(prisma.materialCategory.create).toHaveBeenCalled();
  });

  it('supervisor → 403 MATERIALS_SUPERVISE_ONLY', async () => {
    const { service, prisma } = build();
    await expect(service.create(dto, supervisor().actor)).rejects.toMatchObject(
      { code: ErrorCode.MATERIALS_SUPERVISE_ONLY },
    );
    expect(prisma.materialCategory.create).not.toHaveBeenCalled();
  });

  it('club → 403 MATERIALS_PANEL_SCOPE_REQUIRED', async () => {
    const { service } = build();
    await expect(service.create(dto, club().actor)).rejects.toMatchObject({
      code: ErrorCode.MATERIALS_PANEL_SCOPE_REQUIRED,
    });
  });
});

describe('CategoriesService write rule (G4)', () => {
  describe('update (C10)', () => {
    it('field operator edits a category used only by its own field', async () => {
      const { service, prisma } = build();
      await service.update(CAT, { label: 'Nuevo' }, fieldOperator(9));
      expect(prisma.materialProduct.findFirst).toHaveBeenCalledWith({
        where: {
          material_category_id: CAT,
          local_field_id: { not: 9 },
        },
        select: { id: true },
      });
      expect(prisma.materialCategory.update).toHaveBeenCalled();
    });

    it('field operator on a category used by another field → 403 MATERIALS_CATEGORY_SHARED, nothing written', async () => {
      const { service, prisma } = build();
      prisma.materialProduct.findFirst.mockResolvedValue({ id: 'other' });
      await expect(
        service.update(CAT, { label: 'Nuevo' }, fieldOperator(9)),
      ).rejects.toMatchObject({ code: ErrorCode.MATERIALS_CATEGORY_SHARED });
      expect(prisma.materialCategory.update).not.toHaveBeenCalled();
    });

    it('deactivating a shared category is refused the same way', async () => {
      const { service, prisma } = build();
      prisma.materialProduct.findFirst.mockResolvedValue({ id: 'other' });
      await expect(
        service.update(CAT, { active: false }, fieldOperator(9)),
      ).rejects.toMatchObject({ code: ErrorCode.MATERIALS_CATEGORY_SHARED });
    });

    it.each([
      ['super-admin', superAdmin],
      ['admin anchored to a field', adminOnField],
    ])('%s edits any category without the shared check', async (_n, make) => {
      const { service, prisma } = build();
      prisma.materialProduct.findFirst.mockResolvedValue({ id: 'other' });
      await service.update(CAT, { label: 'Nuevo' }, make());
      expect(prisma.materialCategory.update).toHaveBeenCalled();
      expect(prisma.materialProduct.findFirst).not.toHaveBeenCalled();
    });

    it('admin anchored to a union supervises: 403 and nothing written', async () => {
      const { service, prisma } = build();
      await expect(
        service.update(CAT, { label: 'Nuevo' }, adminOnUnion()),
      ).rejects.toMatchObject({ code: ErrorCode.MATERIALS_SUPERVISE_ONLY });
      expect(prisma.materialCategory.update).not.toHaveBeenCalled();
    });

    it('supervisor cannot edit', async () => {
      const { service, prisma } = build();
      await expect(
        service.update(CAT, { label: 'Nuevo' }, supervisor()),
      ).rejects.toMatchObject({ code: ErrorCode.MATERIALS_SUPERVISE_ONLY });
      expect(prisma.materialCategory.update).not.toHaveBeenCalled();
    });

    it('unknown category → 404 before any scope work', async () => {
      const { service, prisma } = build();
      prisma.materialCategory.findUnique.mockResolvedValue(null);
      await expect(service.update(CAT, {}, fieldOperator())).rejects.toThrow(
        NotFoundException,
      );
    });

    it('keeps category_in_use when deactivating with active products', async () => {
      const { service, prisma } = build();
      prisma.materialProduct.findFirst
        .mockResolvedValueOnce(null) // G4: nobody else uses it
        .mockResolvedValueOnce({ id: 'mine' }); // active product of the field
      await expect(
        service.update(CAT, { active: false }, fieldOperator(9)),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('softDelete (C10)', () => {
    it('shared category → 403 MATERIALS_CATEGORY_SHARED (before category_in_use)', async () => {
      const { service, prisma } = build();
      prisma.materialProduct.findFirst.mockResolvedValue({ id: 'other' });
      await expect(
        service.softDelete(CAT, fieldOperator(9)),
      ).rejects.toMatchObject({ code: ErrorCode.MATERIALS_CATEGORY_SHARED });
    });

    it('own-only category with products → 409 category_in_use', async () => {
      const { service } = build();
      await expect(
        service.softDelete(CAT, fieldOperator(9)),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('admin deactivates an unused category', async () => {
      const { service, prisma } = build();
      prisma.materialCategory.findUnique.mockResolvedValue(
        categoryRow({ _count: { products: 0 } }),
      );
      await expect(service.softDelete(CAT, adminOnField())).resolves.toEqual({
        id: CAT,
        active: false,
      });
    });

    it('admin anchored to a union → 403 MATERIALS_SUPERVISE_ONLY', async () => {
      const { service } = build();
      await expect(
        service.softDelete(CAT, adminOnUnion()),
      ).rejects.toMatchObject({ code: ErrorCode.MATERIALS_SUPERVISE_ONLY });
    });

    it('supervisor → 403 MATERIALS_SUPERVISE_ONLY', async () => {
      const { service } = build();
      await expect(service.softDelete(CAT, supervisor())).rejects.toMatchObject(
        { code: ErrorCode.MATERIALS_SUPERVISE_ONLY },
      );
    });
  });
});
