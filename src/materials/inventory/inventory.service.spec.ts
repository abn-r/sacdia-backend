import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { InventoryService } from './inventory.service';
import {
  buildMaterialsActor,
  type MaterialsActor,
} from '../shared/materials-actor';
import { ErrorCode } from '../../common/errors/error-codes';
import { MATERIALS_LOW_STOCK_MAX, stockStateOf } from './stock-state';

const PRODUCT_ID = '3fa85f64-5717-4562-b3fc-2c963f66afa6';
const OPTION_ID = '11111111-1111-4111-8111-111111111111';
const CAT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CAT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const operator = (lf = 9): MaterialsActor =>
  buildMaterialsActor('op1', { level: 'local_field', localFieldId: lf });
const superAdmin = () => buildMaterialsActor('sa1', { level: 'all' });
const supervisor = (): MaterialsActor =>
  buildMaterialsActor('sv1', { level: 'union', unionId: 2 }, [9, 10]);
const club = (): MaterialsActor => buildMaterialsActor('c1', { level: 'open' });

function row(over: Record<string, unknown> = {}) {
  return {
    id: PRODUCT_ID,
    local_field_id: 9,
    sku: 'SKU1',
    title: 'Pañoleta',
    description: null,
    price_centavos: 1000,
    stock: 10,
    active: true,
    category: { id: CAT_A, slug: 'uniformes', label: 'Uniformes' },
    club_type: { club_type_id: 1, name: 'Conquistadores' },
    local_field: { local_field_id: 9, name: 'Campo Nueve' },
    variants: [],
    _count: { variants: 0 },
    ...over,
  };
}

function build() {
  const tx = {
    materialProduct: {
      update: jest.fn().mockResolvedValue(row()),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn().mockResolvedValue(row()),
    },
    materialVariantOption: {
      update: jest
        .fn()
        .mockResolvedValue({ id: OPTION_ID, label: 'M', stock: 3 }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      aggregate: jest.fn().mockResolvedValue({ _sum: { stock: 7 } }),
    },
  };
  const prisma = {
    materialProduct: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue({
        id: PRODUCT_ID,
        local_field_id: 9,
        _count: { variants: 0 },
      }),
      count: jest.fn().mockResolvedValue(0),
      groupBy: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue(row()),
      update: jest.fn().mockResolvedValue(row()),
    },
    materialCategory: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue({ id: CAT_A }),
    },
    materialOrderLine: { findFirst: jest.fn().mockResolvedValue(null) },
    materialVariantOption: {
      findFirst: jest.fn().mockResolvedValue({ id: OPTION_ID }),
      update: jest.fn(),
      aggregate: jest.fn(),
    },
    local_fields: {
      findUnique: jest.fn().mockResolvedValue({ local_field_id: 9 }),
    },
    club_types: {
      findUnique: jest.fn().mockResolvedValue({ club_type_id: 1 }),
    },
    $transaction: jest.fn((fn: (t: unknown) => unknown) => fn(tx)),
  };
  return { prisma, tx, service: new InventoryService(prisma as never) };
}

describe('stockStateOf', () => {
  it.each([
    [0, 'agotado'],
    [1, 'pocas'],
    [5, 'pocas'],
    [6, 'disponible'],
  ])('stock %i → %s', (stock, state) => {
    expect(stockStateOf(stock)).toBe(state);
  });

  it('low stock constant is 5', () => {
    expect(MATERIALS_LOW_STOCK_MAX).toBe(5);
  });
});

describe('InventoryService.list (C1)', () => {
  it('rejects a club caller with MATERIALS_PANEL_SCOPE_REQUIRED and reads nothing', async () => {
    const { service, prisma } = build();
    await expect(service.list({}, club())).rejects.toMatchObject({
      code: ErrorCode.MATERIALS_PANEL_SCOPE_REQUIRED,
    });
    expect(prisma.materialProduct.findMany).not.toHaveBeenCalled();
  });

  it('limits rows to the reach of a supervisor', async () => {
    const { service, prisma } = build();
    await service.list({}, supervisor());
    expect(prisma.materialProduct.findMany.mock.calls[0][0].where).toEqual({
      local_field_id: { in: [9, 10] },
    });
  });

  it('super-admin sees every field when it does not narrow', async () => {
    const { service, prisma } = build();
    await service.list({}, superAdmin());
    expect(prisma.materialProduct.findMany.mock.calls[0][0].where).toEqual({});
  });

  it('local_field_id narrows inside the reach', async () => {
    const { service, prisma } = build();
    await service.list({ local_field_id: 10 }, supervisor());
    expect(prisma.materialProduct.findMany.mock.calls[0][0].where).toEqual({
      local_field_id: { in: [10] },
    });
  });

  it('local_field_id outside the reach → 403 local_field_scope_violation', async () => {
    const { service } = build();
    await expect(
      service.list({ local_field_id: 99 }, supervisor()),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.list({ local_field_id: 99 }, operator(9)),
    ).rejects.toMatchObject({
      response: { code: 'local_field_scope_violation' },
    });
  });

  it('applies cat, club_type_id and active filters', async () => {
    const { service, prisma } = build();
    await service.list(
      { cat: CAT_A, club_type_id: 2, active: 'true' },
      superAdmin(),
    );
    expect(prisma.materialProduct.findMany.mock.calls[0][0].where).toEqual({
      material_category_id: CAT_A,
      club_type_id: 2,
      active: true,
    });
    await service.list({ active: 'false' }, superAdmin());
    expect(prisma.materialProduct.findMany.mock.calls[1][0].where).toEqual({
      active: false,
    });
    await service.list({ active: 'all' }, superAdmin());
    expect(
      prisma.materialProduct.findMany.mock.calls[2][0].where.active,
    ).toBeUndefined();
  });

  it.each([
    ['agotado', { equals: 0 }],
    ['pocas', { gte: 1, lte: 5 }],
    ['disponible', { gt: 5 }],
  ] as const)('stock=%s buckets the stock column', async (stock, filter) => {
    const { service, prisma } = build();
    await service.list({ stock }, superAdmin());
    expect(
      prisma.materialProduct.findMany.mock.calls[0][0].where.stock,
    ).toEqual(filter);
  });

  it('counters ignore the stock filter and carry by_category', async () => {
    const { service, prisma } = build();
    prisma.materialProduct.groupBy.mockImplementation(
      ({ where }: { where: { stock?: unknown } }) => {
        if (where.stock && (where.stock as { equals?: number }).equals === 0) {
          return Promise.resolve([
            { material_category_id: CAT_A, _count: { _all: 1 } },
          ]);
        }
        if (where.stock) {
          return Promise.resolve([
            { material_category_id: CAT_B, _count: { _all: 2 } },
          ]);
        }
        return Promise.resolve([
          { material_category_id: CAT_A, _count: { _all: 4 } },
          { material_category_id: CAT_B, _count: { _all: 3 } },
        ]);
      },
    );
    prisma.materialCategory.findMany.mockResolvedValue([
      { id: CAT_B, slug: 'libros', label: 'Libros', sort_order: 2 },
      { id: CAT_A, slug: 'uniformes', label: 'Uniformes', sort_order: 1 },
    ]);

    const result = await service.list({ stock: 'disponible' }, superAdmin());

    expect(result.counts).toEqual({
      total: 7,
      agotados: 1,
      pocas: 2,
      by_category: [
        {
          id: CAT_A,
          label: 'Uniformes',
          slug: 'uniformes',
          sort_order: 1,
          products: 4,
          agotados: 1,
          pocas: 0,
        },
        {
          id: CAT_B,
          label: 'Libros',
          slug: 'libros',
          sort_order: 2,
          products: 3,
          agotados: 0,
          pocas: 2,
        },
      ],
    });
    // The unfiltered groupBy has no stock condition.
    const baseCall = prisma.materialProduct.groupBy.mock.calls.find(
      (c: [{ where: { stock?: unknown } }]) => c[0].where.stock === undefined,
    );
    expect(baseCall).toBeDefined();
  });

  it('runs a fixed number of queries whatever the page content', async () => {
    const { service, prisma } = build();
    prisma.materialProduct.findMany.mockResolvedValue(
      Array.from({ length: 20 }, (_, i) => row({ id: `p${i}` })),
    );
    await service.list({}, superAdmin());
    // page + count + 3 groupBy (no categories → no lookup)
    expect(prisma.materialProduct.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.materialProduct.count).toHaveBeenCalledTimes(1);
    expect(prisma.materialProduct.groupBy).toHaveBeenCalledTimes(3);
  });

  it('maps stock_state and local_field per product', async () => {
    const { service, prisma } = build();
    prisma.materialProduct.findMany.mockResolvedValue([
      row({ id: 'p0', stock: 0 }),
      row({ id: 'p1', stock: 1 }),
      row({ id: 'p5', stock: 5 }),
      row({ id: 'p6', stock: 6 }),
    ]);
    const { data } = await service.list({}, superAdmin());
    expect(data.map((p) => p.stock_state)).toEqual([
      'agotado',
      'pocas',
      'pocas',
      'disponible',
    ]);
    expect(data[0].local_field).toEqual({
      local_field_id: 9,
      name: 'Campo Nueve',
    });
  });

  it('pageSize: 100 for a multi-field reach, 500 for one field', async () => {
    const multi = build();
    await multi.service.list({ pageSize: 500 }, supervisor());
    expect(multi.prisma.materialProduct.findMany.mock.calls[0][0].take).toBe(
      100,
    );
    const single = build();
    await single.service.list({ pageSize: 500 }, operator(9));
    expect(single.prisma.materialProduct.findMany.mock.calls[0][0].take).toBe(
      500,
    );
    const narrowed = build();
    await narrowed.service.list(
      { pageSize: 300, local_field_id: 9 },
      supervisor(),
    );
    expect(narrowed.prisma.materialProduct.findMany.mock.calls[0][0].take).toBe(
      300,
    );
  });

  it('viewer: operate vs supervise, multi_field from the reach', async () => {
    const { service } = build();
    expect((await service.list({}, operator())).viewer).toEqual({
      can_operate: true,
      multi_field: false,
    });
    expect((await service.list({}, supervisor())).viewer).toEqual({
      can_operate: false,
      multi_field: true,
    });
    expect((await service.list({}, superAdmin())).viewer).toEqual({
      can_operate: true,
      multi_field: true,
    });
  });

  describe('sort=catalog', () => {
    const light = (
      id: string,
      title: string,
      stock: number,
      sort_order: number,
      label: string,
    ) => ({ id, title, stock, category: { sort_order, label } });

    it('orders by category, then agotado / pocas / rest, then title; pages by id', async () => {
      const { service, prisma } = build();
      prisma.materialProduct.findMany
        .mockResolvedValueOnce([
          light('a-rest-b', 'Bota', 20, 1, 'Uniformes'),
          light('b-libro', 'Atlas', 3, 2, 'Libros'),
          light('a-low', 'Zapato', 2, 1, 'Uniformes'),
          light('a-rest-a', 'Abrigo', 9, 1, 'Uniformes'),
          light('a-out', 'Yoyo', 0, 1, 'Uniformes'),
        ])
        .mockImplementationOnce(
          ({ where }: { where: { id: { in: string[] } } }) =>
            Promise.resolve(
              [...where.id.in].reverse().map((id) => row({ id })),
            ),
        );

      const result = await service.list({ sort: 'catalog' }, superAdmin());

      expect(result.data.map((p) => p.id)).toEqual([
        'a-out',
        'a-low',
        'a-rest-a',
        'a-rest-b',
        'b-libro',
      ]);
      expect(result.total).toBe(5);
      // total comes from the light rows: no count() call
      expect(prisma.materialProduct.count).not.toHaveBeenCalled();
    });

    it('slices the page before loading the full rows', async () => {
      const { service, prisma } = build();
      prisma.materialProduct.findMany
        .mockResolvedValueOnce([
          light('p1', 'A', 0, 1, 'U'),
          light('p2', 'B', 0, 1, 'U'),
          light('p3', 'C', 0, 1, 'U'),
        ])
        .mockImplementationOnce(
          ({ where }: { where: { id: { in: string[] } } }) =>
            Promise.resolve(where.id.in.map((id) => row({ id }))),
        );
      const result = await service.list(
        { sort: 'catalog', page: 2, pageSize: 2 },
        superAdmin(),
      );
      expect(result.data.map((p) => p.id)).toEqual(['p3']);
      expect(result.total).toBe(3);
    });
  });
});

describe('InventoryService.getById (C2)', () => {
  it('club → 403 MATERIALS_PANEL_SCOPE_REQUIRED', async () => {
    const { service } = build();
    await expect(service.getById(PRODUCT_ID, club())).rejects.toMatchObject({
      code: ErrorCode.MATERIALS_PANEL_SCOPE_REQUIRED,
    });
  });

  it('returns the product with stock_state and local_field', async () => {
    const { service, prisma } = build();
    prisma.materialProduct.findUnique.mockResolvedValue(row({ stock: 3 }));
    const result = await service.getById(PRODUCT_ID, supervisor());
    expect(result.stock_state).toBe('pocas');
    expect(result.local_field.name).toBe('Campo Nueve');
  });

  it('a product of a field outside the reach → 404', async () => {
    const { service, prisma } = build();
    prisma.materialProduct.findUnique.mockResolvedValue(
      row({ local_field_id: 77 }),
    );
    await expect(service.getById(PRODUCT_ID, operator(9))).rejects.toThrow(
      NotFoundException,
    );
  });
});

describe('InventoryService.create (C3)', () => {
  const dto = {
    sku: 'SKU1',
    title: 'Pañoleta',
    material_category_id: CAT_A,
    club_type_id: 1,
    price_centavos: 1000,
  };

  it('operator creates in its own field', async () => {
    const { service, prisma } = build();
    await service.create(dto, operator(9));
    expect(
      prisma.materialProduct.create.mock.calls[0][0].data.local_field_id,
    ).toBe(9);
  });

  it('operator naming another field → 403 local_field_scope_violation', async () => {
    const { service, prisma } = build();
    await expect(service.create(dto, operator(9), 10)).rejects.toMatchObject({
      response: { code: 'local_field_scope_violation' },
    });
    expect(prisma.materialProduct.create).not.toHaveBeenCalled();
  });

  it('super-admin must name the field', async () => {
    const { service } = build();
    await expect(service.create(dto, superAdmin())).rejects.toBeInstanceOf(
      BadRequestException,
    );
    const { service: ok, prisma } = build();
    await ok.create(dto, superAdmin(), 12);
    expect(
      prisma.materialProduct.create.mock.calls[0][0].data.local_field_id,
    ).toBe(12);
  });

  it('supervisor → 403 MATERIALS_SUPERVISE_ONLY, nothing written', async () => {
    const { service, prisma } = build();
    await expect(service.create(dto, supervisor(), 9)).rejects.toMatchObject({
      code: ErrorCode.MATERIALS_SUPERVISE_ONLY,
    });
    expect(prisma.materialProduct.create).not.toHaveBeenCalled();
  });

  it('club → 403 MATERIALS_PANEL_SCOPE_REQUIRED', async () => {
    const { service } = build();
    await expect(service.create(dto, club())).rejects.toMatchObject({
      code: ErrorCode.MATERIALS_PANEL_SCOPE_REQUIRED,
    });
  });
});

describe('product writes are scoped to the operated field (G3)', () => {
  const stockDto = { mode: 'add', qty: 1 } as const;

  const writes: Array<
    [string, (s: InventoryService, a: MaterialsActor) => Promise<unknown>]
  > = [
    ['update', (s, a) => s.update(PRODUCT_ID, { title: 'X' }, a)],
    ['softDelete', (s, a) => s.softDelete(PRODUCT_ID, a)],
    [
      'updateVariantStock',
      (s, a) => s.updateVariantStock(PRODUCT_ID, OPTION_ID, { stock: 3 }, a),
    ],
    ['adjustStock', (s, a) => s.adjustStock(PRODUCT_ID, { ...stockDto }, a)],
  ];

  describe.each(writes)('%s', (_name, run) => {
    it('product of another field → 404, nothing written', async () => {
      const { service, prisma, tx } = build();
      await expect(run(service, operator(10))).rejects.toThrow(
        NotFoundException,
      );
      expect(prisma.materialProduct.update).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(tx.materialProduct.update).not.toHaveBeenCalled();
    });

    it('supervisor → 403 MATERIALS_SUPERVISE_ONLY, nothing written', async () => {
      const { service, prisma, tx } = build();
      await expect(run(service, supervisor())).rejects.toMatchObject({
        code: ErrorCode.MATERIALS_SUPERVISE_ONLY,
      });
      expect(prisma.materialProduct.update).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(tx.materialProduct.update).not.toHaveBeenCalled();
    });

    it('operator of the field proceeds', async () => {
      const { service } = build();
      await expect(run(service, operator(9))).resolves.toBeDefined();
    });

    it('super-admin operates any field', async () => {
      const { service } = build();
      await expect(run(service, superAdmin())).resolves.toBeDefined();
    });
  });

  it('unknown product → 404', async () => {
    const { service, prisma } = build();
    prisma.materialProduct.findUnique.mockResolvedValue(null);
    await expect(service.update(PRODUCT_ID, {}, operator())).rejects.toThrow(
      NotFoundException,
    );
  });

  it('softDelete keeps the open-orders guard', async () => {
    const { service, prisma } = build();
    prisma.materialOrderLine.findFirst.mockResolvedValue({ id: 'l1' });
    await expect(
      service.softDelete(PRODUCT_ID, operator()),
    ).rejects.toMatchObject({ response: { code: 'has_open_orders' } });
  });
});

describe('InventoryService.adjustStock (C6)', () => {
  it('add increments atomically', async () => {
    const { service, tx } = build();
    await service.adjustStock(PRODUCT_ID, { mode: 'add', qty: 4 }, operator());
    expect(tx.materialProduct.update).toHaveBeenCalledWith({
      where: { id: PRODUCT_ID },
      data: { stock: { increment: 4 } },
    });
  });

  it('set writes the absolute value (0 allowed)', async () => {
    const { service, tx } = build();
    await service.adjustStock(PRODUCT_ID, { mode: 'set', qty: 0 }, operator());
    expect(tx.materialProduct.update).toHaveBeenCalledWith({
      where: { id: PRODUCT_ID },
      data: { stock: 0 },
    });
  });

  it('subtract guards with stock >= qty in the WHERE', async () => {
    const { service, tx } = build();
    await service.adjustStock(
      PRODUCT_ID,
      { mode: 'subtract', qty: 3 },
      operator(),
    );
    expect(tx.materialProduct.updateMany).toHaveBeenCalledWith({
      where: { id: PRODUCT_ID, stock: { gte: 3 } },
      data: { stock: { decrement: 3 } },
    });
  });

  it('subtract below zero → 422 MATERIALS_STOCK_NEGATIVE', async () => {
    const { service, tx } = build();
    tx.materialProduct.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.adjustStock(
        PRODUCT_ID,
        { mode: 'subtract', qty: 99 },
        operator(),
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.MATERIALS_STOCK_NEGATIVE,
      status: 422,
    });
  });

  it('add / subtract need qty >= 1', async () => {
    const { service, prisma } = build();
    await expect(
      service.adjustStock(PRODUCT_ID, { mode: 'add', qty: 0 }, operator()),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  describe('products with variants', () => {
    const withVariants = (prisma: ReturnType<typeof build>['prisma']) =>
      prisma.materialProduct.findUnique.mockResolvedValue({
        id: PRODUCT_ID,
        local_field_id: 9,
        _count: { variants: 1 },
      });

    it('no variant_option_id → 422 MATERIALS_VARIANT_REQUIRED', async () => {
      const { service, prisma } = build();
      withVariants(prisma);
      await expect(
        service.adjustStock(PRODUCT_ID, { mode: 'add', qty: 1 }, operator()),
      ).rejects.toMatchObject({
        code: ErrorCode.MATERIALS_VARIANT_REQUIRED,
        status: 422,
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('option not of the product → 404', async () => {
      const { service, prisma } = build();
      withVariants(prisma);
      prisma.materialVariantOption.findFirst.mockResolvedValue(null);
      await expect(
        service.adjustStock(
          PRODUCT_ID,
          { mode: 'add', qty: 1, variant_option_id: OPTION_ID },
          operator(),
        ),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('adjusts the option and sets product stock to the sum of options', async () => {
      const { service, prisma, tx } = build();
      withVariants(prisma);
      await service.adjustStock(
        PRODUCT_ID,
        { mode: 'set', qty: 4, variant_option_id: OPTION_ID },
        operator(),
      );
      expect(prisma.materialVariantOption.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: OPTION_ID, variant: { product_id: PRODUCT_ID } },
        }),
      );
      expect(tx.materialVariantOption.update).toHaveBeenCalledWith({
        where: { id: OPTION_ID },
        data: { stock: 4 },
      });
      expect(tx.materialProduct.update).toHaveBeenCalledWith({
        where: { id: PRODUCT_ID },
        data: { stock: 7 },
      });
    });

    it('subtract on an option below zero → 422 and product stock untouched', async () => {
      const { service, prisma, tx } = build();
      withVariants(prisma);
      tx.materialVariantOption.updateMany.mockResolvedValue({ count: 0 });
      await expect(
        service.adjustStock(
          PRODUCT_ID,
          { mode: 'subtract', qty: 5, variant_option_id: OPTION_ID },
          operator(),
        ),
      ).rejects.toMatchObject({ code: ErrorCode.MATERIALS_STOCK_NEGATIVE });
      expect(tx.materialProduct.update).not.toHaveBeenCalled();
    });
  });
});
