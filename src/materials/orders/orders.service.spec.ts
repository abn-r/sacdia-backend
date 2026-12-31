import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { OrdersService } from './orders.service';
import { isLineShort } from './stock.service';
import {
  buildMaterialsActor,
  type MaterialsActor,
} from '../shared/materials-actor';

const ORDER_ID = '3fa85f64-5717-4562-b3fc-2c963f66afa6';
const LINE_A = '11111111-1111-4111-8111-111111111111';
const LINE_B = '22222222-2222-4222-8222-222222222222';
const CLABE = '012345678901234567';

const operator = (lf = 9): MaterialsActor =>
  buildMaterialsActor('op1', { level: 'local_field', localFieldId: lf });
const superAdmin = () => buildMaterialsActor('sa1', { level: 'all' });
const supervisor = (): MaterialsActor =>
  buildMaterialsActor('sv1', { level: 'union', unionId: 2 }, [9, 10]);
const club = (
  userId = 'owner',
  sectionId: number | null = null,
): MaterialsActor =>
  buildMaterialsActor(userId, { level: 'open' }, [], sectionId);

function line(over: Record<string, unknown> = {}) {
  return {
    id: LINE_A,
    order_id: ORDER_ID,
    product_id: 'p1',
    variant_option_id: null,
    qty: 3,
    price_centavos: 1000,
    disponibilidad: 'pendiente',
    qty_disponible: null,
    line_total_centavos: 3000,
    product: {
      id: 'p1',
      sku: 'SKU1',
      title: 'Pañoleta',
      stock: 12,
      category: { label: 'Uniformes' },
    },
    variant_option: null,
    ...over,
  };
}

function orderRow(over: Record<string, unknown> = {}) {
  const now = new Date('2026-12-01T10:00:00Z');
  return {
    id: ORDER_ID,
    local_field_id: 9,
    folio_referencia: 'SOL20260001',
    estado: 'en_revision',
    club_section_id: 5,
    created_by: 'owner',
    approved_by: null,
    validated_by: null,
    delivered_by: null,
    cancelled_by: null,
    subtotal_centavos: 3000,
    envio_centavos: 500,
    total_centavos: 3500,
    entrega: 'envio',
    notas: null,
    cancel_reason: null,
    refund_pending: false,
    refund_done_at: null,
    refund_done_by: null,
    bank_name: null,
    bank_account_clabe: null,
    account_holder: null,
    pickup_address: null,
    created_at: now,
    step_since: now,
    approved_at: null,
    paid_at: null,
    delivered_at: null,
    cancelled_at: null,
    lines: [line({ disponibilidad: 'disponible', qty_disponible: 3 })],
    creator: {
      user_id: 'owner',
      name: 'Ana',
      paternal_last_name: 'Pérez',
      maternal_last_name: null,
    },
    club_section: {
      club_section_id: 5,
      club_types: { club_type_id: 2, name: 'Conquistadores' },
      clubs: { club_id: 7, name: 'Orión' },
    },
    local_field: { local_field_id: 9, name: 'Campo Norte', abbreviation: 'CN' },
    _count: { comprobantes: 0 },
    ...over,
  };
}

function makePrisma() {
  const tx = {
    materialOrder: { update: jest.fn(), create: jest.fn() },
    materialOrderLine: { update: jest.fn(), findMany: jest.fn() },
  };
  const prisma = {
    materialOrder: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      groupBy: jest.fn().mockResolvedValue([]),
      update: jest.fn(),
    },
    materialOrderLine: { findMany: jest.fn().mockResolvedValue([]) },
    materialComprobante: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    materialConfig: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
    },
    field_payment_order_configs: { findMany: jest.fn().mockResolvedValue([]) },
    local_fields: { findMany: jest.fn().mockResolvedValue([]) },
    users: { findMany: jest.fn().mockResolvedValue([]) },
    club_sections: { findUnique: jest.fn() },
    materialProduct: { findMany: jest.fn() },
    materialVariantOption: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  return { prisma, tx };
}

function makeService() {
  const { prisma, tx } = makePrisma();
  const events = { logEvent: jest.fn() };
  const folio = {
    allocate: jest.fn().mockResolvedValue({ folio_referencia: 'SOL1' }),
  };
  const stock = {
    decrementForApproval: jest.fn().mockResolvedValue(undefined),
    restoreForCancel: jest.fn().mockResolvedValue(undefined),
  };
  const service = new OrdersService(
    prisma as never,
    events as never,
    folio as never,
    stock as never,
  );
  return { service, prisma, tx, events, folio, stock };
}

/** The field account every happy-path approve needs. */
function withAccount(prisma: ReturnType<typeof makePrisma>['prisma']) {
  prisma.field_payment_order_configs.findMany.mockResolvedValue([
    {
      local_field_id: 9,
      active: true,
      bank_name: 'BBVA',
      bank_holder: 'Campo Norte',
      bank_clabe: '0123 4567 8901 2345 67',
    },
  ]);
}

const permissionDenied = (code: string) =>
  expect.objectContaining({ response: expect.objectContaining({ code }) });

// ---------------------------------------------------------------------------
describe('OrdersService.list', () => {
  it('club: forces created_by = me and keeps the club field narrowing', async () => {
    const { service, prisma } = makeService();
    await service.list({}, club('owner'), 9);
    const { where } = prisma.materialOrder.findMany.mock.calls[0][0];
    expect(where.AND).toEqual([{ created_by: 'owner' }, { local_field_id: 9 }]);
  });

  it('club board: own orders and those of their section, in list and history', async () => {
    const { service, prisma } = makeService();
    await service.list({}, club('treasurer', 5), 9);
    await service.historial({}, 'treasurer', 9, 5);
    const expected = [
      { OR: [{ created_by: 'treasurer' }, { club_section_id: 5 }] },
      { local_field_id: 9 },
    ];
    const calls = prisma.materialOrder.findMany.mock.calls;
    expect(calls[0][0].where.AND).toEqual(expected);
    expect(calls[1][0].where.AND).toEqual(expected);
  });

  it('each row says who made the order', async () => {
    const { service, prisma } = makeService();
    prisma.materialOrder.findMany.mockResolvedValue([orderRow()]);
    const { data } = await service.list({}, club('treasurer', 5), 9);
    expect(data[0].created_by).toBe('owner');
  });

  it('operate: restricts to its own field', async () => {
    const { service, prisma } = makeService();
    await service.list({}, operator(9));
    const { where } = prisma.materialOrder.findMany.mock.calls[0][0];
    expect(where.AND).toEqual([{ local_field_id: { in: [9] } }]);
  });

  it('supervise: restricts to the fields of the territory', async () => {
    const { service, prisma } = makeService();
    await service.list({}, supervisor());
    const { where } = prisma.materialOrder.findMany.mock.calls[0][0];
    expect(where.AND).toEqual([{ local_field_id: { in: [9, 10] } }]);
  });

  it('super-admin: no field restriction', async () => {
    const { service, prisma } = makeService();
    await service.list({}, superAdmin());
    expect(prisma.materialOrder.findMany.mock.calls[0][0].where).toEqual({});
  });

  it('narrows with local_field_id inside the reach', async () => {
    const { service, prisma } = makeService();
    await service.list({ local_field_id: 10 }, supervisor());
    const { where } = prisma.materialOrder.findMany.mock.calls[0][0];
    expect(where.AND).toEqual([{ local_field_id: 10 }]);
  });

  it('local_field_id outside the reach → 403 local_field_scope_violation', async () => {
    const { service } = makeService();
    await expect(
      service.list({ local_field_id: 99 }, supervisor()),
    ).rejects.toMatchObject({
      response: { code: 'local_field_scope_violation' },
    });
    await expect(
      service.list({ local_field_id: 99 }, operator(9)),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  describe('queues and steps', () => {
    const whereFor = async (query: Record<string, unknown>) => {
      const { service, prisma } = makeService();
      await service.list(query, superAdmin());
      return prisma.materialOrder.findMany.mock.calls[0][0].where.AND;
    };
    const review = { estado: 'en_revision' };
    const receipt = {
      estado: 'aprobada',
      comprobantes: { some: { status: 'pendiente' } },
    };
    const deliver = { estado: 'pagada' };

    it('todo = review, receipt or deliver', async () => {
      expect(await whereFor({ queue: 'todo' })).toEqual([
        { OR: [review, receipt, deliver] },
      ]);
    });
    it.each([
      ['review', review],
      ['receipt', receipt],
      ['deliver', deliver],
    ])('todo + step=%s narrows to that step', async (step, expected) => {
      expect(await whereFor({ queue: 'todo', step })).toEqual([expected]);
    });
    it('waiting = aprobada without a pending receipt', async () => {
      expect(await whereFor({ queue: 'waiting' })).toEqual([
        {
          estado: 'aprobada',
          comprobantes: { none: { status: 'pendiente' } },
        },
      ]);
    });
    it('refunds = cancelada with the refund pending', async () => {
      expect(await whereFor({ queue: 'refunds' })).toEqual([
        { estado: 'cancelada', refund_pending: true },
      ]);
    });
    it('closed = entregada or cancelada, narrowed by closed=', async () => {
      expect(await whereFor({ queue: 'closed' })).toEqual([
        { estado: { in: ['entregada', 'cancelada'] } },
      ]);
      expect(await whereFor({ queue: 'closed', closed: 'cancelada' })).toEqual([
        { estado: 'cancelada' },
      ]);
    });
    it('ignores step outside queue=todo', async () => {
      expect(await whereFor({ queue: 'waiting', step: 'review' })).toEqual([
        {
          estado: 'aprobada',
          comprobantes: { none: { status: 'pendiente' } },
        },
      ]);
    });
    it('club_id, entrega and legacy filters compose', async () => {
      expect(
        await whereFor({
          club_id: 7,
          entrega: 'recoger',
          estado: 'aprobada',
          club_section_id: 5,
        }),
      ).toEqual([
        { estado: 'aprobada' },
        { club_section_id: 5 },
        { club_section: { main_club_id: 7 } },
        { entrega: 'recoger' },
      ]);
    });
  });

  describe('sort', () => {
    const orderByFor = async (query: Record<string, unknown>) => {
      const { service, prisma } = makeService();
      await service.list(query, superAdmin());
      return prisma.materialOrder.findMany.mock.calls[0][0].orderBy;
    };
    it.each(['todo', 'waiting', 'refunds'])(
      'queue=%s defaults to step_since ascending',
      async (queue) => {
        expect(await orderByFor({ queue })).toEqual([
          { step_since: 'asc' },
          { id: 'asc' },
        ]);
      },
    );
    it('closed defaults to -step_since', async () => {
      expect(await orderByFor({ queue: 'closed' })).toEqual([
        { step_since: 'desc' },
        { id: 'asc' },
      ]);
    });
    it('no queue keeps -created_at (the app relies on it)', async () => {
      expect(await orderByFor({})).toEqual([
        { created_at: 'desc' },
        { id: 'asc' },
      ]);
    });
    it('explicit sort wins', async () => {
      expect(await orderByFor({ queue: 'todo', sort: '-created_at' })).toEqual([
        { created_at: 'desc' },
        { id: 'asc' },
      ]);
    });
  });

  it('runs a fixed number of queries per page and fills the summary fields', async () => {
    const { service, prisma } = makeService();
    const rows = ['o1', 'o2', 'o3'].map((id) => ({
      ...orderRow({ id, estado: id === 'o2' ? 'aprobada' : 'en_revision' }),
    }));
    prisma.materialOrder.findMany.mockResolvedValue(rows);
    prisma.materialOrder.count.mockResolvedValue(3);
    prisma.materialOrderLine.findMany.mockResolvedValue([
      {
        order_id: 'o1',
        qty: 2,
        disponibilidad: 'pendiente',
        qty_disponible: null,
      },
      { order_id: 'o1', qty: 4, disponibilidad: 'parcial', qty_disponible: 1 },
      { order_id: 'o1', qty: 5, disponibilidad: 'agotado', qty_disponible: 0 },
      {
        order_id: 'o2',
        qty: 3,
        disponibilidad: 'disponible',
        qty_disponible: 3,
      },
    ]);
    prisma.materialComprobante.findMany.mockResolvedValue([
      { order_id: 'o2', status: 'pendiente', monto_centavos: 100 },
      { order_id: 'o2', status: 'rechazado', monto_centavos: 100 },
      { order_id: 'o3', status: 'aprobado', monto_centavos: 3500 },
    ]);

    const result = await service.list({}, superAdmin());

    expect(prisma.materialOrder.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.materialOrder.count).toHaveBeenCalledTimes(1);
    expect(prisma.materialOrderLine.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.materialComprobante.findMany).toHaveBeenCalledTimes(1);

    const [o1, o2, o3] = result.data;
    expect(o1).toMatchObject({
      stage: 'review',
      lines_count: 3,
      unresolved_lines: 1,
      pieces: 3, // pendiente 2 + parcial 1 + agotado 0
      receipts: { pending: 0, rejected: 0 },
      paid_centavos: null,
      club: { club_id: 7, name: 'Orión' },
      section: {
        club_section_id: 5,
        club_type_id: 2,
        club_type_name: 'Conquistadores',
      },
      local_field: {
        local_field_id: 9,
        name: 'Campo Norte',
        abbreviation: 'CN',
      },
      entrega: 'envio',
    });
    expect(o2).toMatchObject({
      stage: 'receipt',
      receipts: { pending: 1, rejected: 1 },
    });
    expect(o3.paid_centavos).toBe(3500);
    expect(result).toMatchObject({ total: 3, page: 1, pageSize: 20 });
  });

  describe('triage signals', () => {
    const lineRow = (over: Record<string, unknown> = {}) => ({
      order_id: 'o1',
      qty: 3,
      disponibilidad: 'disponible',
      qty_disponible: 3,
      product: { stock: 10 },
      variant_option: null,
      ...over,
    });
    const receiptRow = (over: Record<string, unknown> = {}) => ({
      order_id: 'o1',
      status: 'pendiente',
      monto_centavos: 3500,
      created_at: new Date('2026-12-02T10:00:00Z'),
      ...over,
    });

    async function listOne(
      order: Record<string, unknown>,
      lines: unknown[] = [],
      receipts: unknown[] = [],
    ) {
      const { service, prisma } = makeService();
      prisma.materialOrder.findMany.mockResolvedValue([
        orderRow({ id: 'o1', ...order }),
      ]);
      prisma.materialOrderLine.findMany.mockResolvedValue(lines);
      prisma.materialComprobante.findMany.mockResolvedValue(receipts);
      const result = await service.list({}, superAdmin());
      return { row: result.data[0], prisma };
    }

    describe('has_payment_data', () => {
      it('is true when the frozen bank snapshot is present', async () => {
        const { row } = await listOne({
          estado: 'aprobada',
          bank_name: 'BBVA',
          bank_account_clabe: CLABE,
        });
        expect(row.has_payment_data).toBe(true);
      });

      it('is false without the snapshot (e.g. cancelled before approval)', async () => {
        const { row } = await listOne({ estado: 'cancelada' });
        expect(row.has_payment_data).toBe(false);
      });

      it('is false in en_revision even if columns were filled', async () => {
        const { row } = await listOne({
          estado: 'en_revision',
          bank_name: 'BBVA',
          bank_account_clabe: CLABE,
        });
        expect(row.has_payment_data).toBe(false);
      });

      it('selects the bank columns in the page query', async () => {
        const { prisma } = await listOne({});
        const args = prisma.materialOrder.findMany.mock.calls[0][0];
        expect(args.select).toMatchObject({
          bank_name: true,
          bank_account_clabe: true,
        });
      });
    });

    describe('receipts.mismatch', () => {
      it('is false when the declared amount equals the total', async () => {
        const { row } = await listOne(
          { estado: 'aprobada' },
          [],
          [receiptRow({ monto_centavos: 3500 })],
        );
        expect(row.receipts?.mismatch).toBe(false);
        expect(row.receipts?.pending).toBe(1);
      });

      it('is true when the declared amount differs (below or above)', async () => {
        const below = await listOne(
          { estado: 'aprobada' },
          [],
          [receiptRow({ monto_centavos: 3499 })],
        );
        const above = await listOne(
          { estado: 'aprobada' },
          [],
          [receiptRow({ monto_centavos: 3501 })],
        );
        expect(below.row.receipts?.mismatch).toBe(true);
        expect(above.row.receipts?.mismatch).toBe(true);
      });

      it('is false without a pending receipt', async () => {
        const none = await listOne({ estado: 'aprobada' });
        const rejected = await listOne(
          { estado: 'aprobada' },
          [],
          [receiptRow({ status: 'rechazado', monto_centavos: 1 })],
        );
        expect(none.row.receipts?.mismatch).toBe(false);
        expect(rejected.row.receipts?.mismatch).toBe(false);
      });

      it('is false when the pending receipt has no declared amount', async () => {
        const { row } = await listOne(
          { estado: 'aprobada' },
          [],
          [receiptRow({ monto_centavos: null })],
        );
        expect(row.receipts?.mismatch).toBe(false);
      });

      it('compares the MOST RECENT pending receipt only, whatever the row order', async () => {
        const older = receiptRow({
          monto_centavos: 100,
          created_at: new Date('2026-12-01T10:00:00Z'),
        });
        const newer = receiptRow({
          monto_centavos: 3500,
          created_at: new Date('2026-12-03T10:00:00Z'),
        });
        const a = await listOne({ estado: 'aprobada' }, [], [older, newer]);
        const b = await listOne({ estado: 'aprobada' }, [], [newer, older]);
        expect(a.row.receipts?.mismatch).toBe(false);
        expect(b.row.receipts?.mismatch).toBe(false);
        expect(a.row.receipts?.pending).toBe(2);
      });
    });

    describe('shortage', () => {
      it('is false when the quantity equals the stock (boundary)', async () => {
        const { row } = await listOne({}, [
          lineRow({ qty: 10, qty_disponible: 10, product: { stock: 10 } }),
        ]);
        expect(row.shortage).toBe(false);
      });

      it('is true when the quantity is above the product stock', async () => {
        const { row } = await listOne({}, [
          lineRow({ qty: 11, qty_disponible: 11, product: { stock: 10 } }),
        ]);
        expect(row.shortage).toBe(true);
      });

      it('ignores a line marked unavailable (agotado)', async () => {
        const { row } = await listOne({}, [
          lineRow({
            qty: 50,
            disponibilidad: 'agotado',
            qty_disponible: 0,
            product: { stock: 0 },
          }),
        ]);
        expect(row.shortage).toBe(false);
      });

      it('uses the pieces still pending resolution (qty)', async () => {
        const { row } = await listOne({}, [
          lineRow({
            qty: 5,
            disponibilidad: 'pendiente',
            qty_disponible: null,
            product: { stock: 4 },
          }),
        ]);
        expect(row.shortage).toBe(true);
      });

      it('uses qty_disponible for a partial line', async () => {
        const ok = await listOne({}, [
          lineRow({
            qty: 9,
            disponibilidad: 'parcial',
            qty_disponible: 2,
            product: { stock: 2 },
          }),
        ]);
        const short = await listOne({}, [
          lineRow({
            qty: 9,
            disponibilidad: 'parcial',
            qty_disponible: 3,
            product: { stock: 2 },
          }),
        ]);
        expect(ok.row.shortage).toBe(false);
        expect(short.row.shortage).toBe(true);
      });

      it('checks the variant option stock when the line has one', async () => {
        const optionShort = await listOne({}, [
          lineRow({
            qty: 3,
            qty_disponible: 3,
            product: { stock: 100 },
            variant_option: { stock: 2 },
          }),
        ]);
        const optionEqual = await listOne({}, [
          lineRow({
            qty: 3,
            qty_disponible: 3,
            product: { stock: 100 },
            variant_option: { stock: 3 },
          }),
        ]);
        expect(optionShort.row.shortage).toBe(true);
        expect(optionEqual.row.shortage).toBe(false);
      });

      it('is true when one of several lines is short', async () => {
        const { row } = await listOne({}, [
          lineRow({ qty: 1, qty_disponible: 1 }),
          lineRow({ qty: 20, qty_disponible: 20, product: { stock: 5 } }),
        ]);
        expect(row.shortage).toBe(true);
      });

      it('is false for rows in other states even with a short line', async () => {
        for (const estado of ['aprobada', 'pagada', 'entregada', 'cancelada']) {
          const { row } = await listOne({ estado }, [
            lineRow({ qty: 20, qty_disponible: 20, product: { stock: 5 } }),
          ]);
          expect(row.shortage).toBe(false);
        }
      });

      it('shares the verdict with the approve rule (isLineShort)', () => {
        expect(isLineShort(3, 3, null)).toBe(false);
        expect(isLineShort(4, 3, null)).toBe(true);
        expect(isLineShort(3, 10, 2)).toBe(true);
        expect(isLineShort(0, 0, 0)).toBe(false);
      });
    });

    describe('query count', () => {
      it('stays at 4 queries for 1 row and for many rows', async () => {
        const counts: number[] = [];
        for (const n of [1, 60]) {
          const { service, prisma } = makeService();
          const ids = Array.from({ length: n }, (_, i) => `o${i}`);
          prisma.materialOrder.findMany.mockResolvedValue(
            ids.map((id) => orderRow({ id, estado: 'en_revision' })),
          );
          prisma.materialOrderLine.findMany.mockResolvedValue(
            ids.map((id) => lineRow({ order_id: id, qty: 99 })),
          );
          prisma.materialComprobante.findMany.mockResolvedValue(
            ids.map((id) => receiptRow({ order_id: id })),
          );
          const result = await service.list({ pageSize: 100 }, superAdmin());
          expect(result.data).toHaveLength(n);
          expect(result.data.every((d) => d.shortage)).toBe(true);
          counts.push(
            prisma.materialOrder.findMany.mock.calls.length +
              prisma.materialOrder.count.mock.calls.length +
              prisma.materialOrderLine.findMany.mock.calls.length +
              prisma.materialComprobante.findMany.mock.calls.length,
          );
        }
        expect(counts).toEqual([4, 4]);
      });

      it('adds no query for the signals on an empty page', async () => {
        const { service, prisma } = makeService();
        const result = await service.list({}, superAdmin());
        expect(result.data).toEqual([]);
        expect(prisma.materialOrderLine.findMany).not.toHaveBeenCalled();
        expect(prisma.materialComprobante.findMany).not.toHaveBeenCalled();
      });
    });
  });

  it('skips the page queries when the page is empty', async () => {
    const { service, prisma } = makeService();
    await service.list({}, superAdmin());
    expect(prisma.materialOrderLine.findMany).not.toHaveBeenCalled();
    expect(prisma.materialComprobante.findMany).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
describe('OrdersService.counts', () => {
  it('rejects the club mode with MATERIALS_PANEL_SCOPE_REQUIRED', async () => {
    const { service } = makeService();
    await expect(service.counts({}, club())).rejects.toMatchObject({
      response: { code: 'MATERIALS_PANEL_SCOPE_REQUIRED' },
    });
  });

  it('computes todo, waiting, refunds, closed, late, oldest and the viewer', async () => {
    const { service, prisma } = makeService();
    prisma.materialOrder.groupBy.mockResolvedValue([
      { estado: 'en_revision', _count: { _all: 4 } },
      { estado: 'aprobada', _count: { _all: 5 } },
      { estado: 'pagada', _count: { _all: 2 } },
      { estado: 'entregada', _count: { _all: 10 } },
      { estado: 'cancelada', _count: { _all: 3 } },
    ]);
    // count calls in order: receipt, refunds, late
    prisma.materialOrder.count
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(3);
    prisma.materialOrder.findFirst.mockResolvedValue({
      id: 'oldest',
      estado: 'aprobada',
      step_since: new Date('2026-11-20T00:00:00Z'),
    });
    prisma.local_fields.findMany.mockResolvedValue([
      { local_field_id: 9, name: 'Campo Norte' },
      { local_field_id: 10, name: 'Campo Sur' },
    ]);
    withAccount(prisma);

    const result = await service.counts({}, supervisor());

    expect(result).toEqual({
      viewer: {
        mode: 'supervise',
        scope: { level: 'union', id: 2 },
        can_operate: false,
        multi_field: true,
        fields: [
          { local_field_id: 9, name: 'Campo Norte', has_account: true },
          { local_field_id: 10, name: 'Campo Sur', has_account: false },
        ],
      },
      todo: {
        total: 4 + 2 + 2,
        review: 4,
        receipt: 2,
        deliver: 2,
        late: 3,
        oldest: {
          order_id: 'oldest',
          stage: 'receipt',
          step_since: '2026-11-20T00:00:00.000Z',
        },
      },
      waiting: 3,
      refunds: 1,
      closed: 13,
    });
    const groupWhere = prisma.materialOrder.groupBy.mock.calls[0][0].where;
    expect(groupWhere).toEqual({ local_field_id: { in: [9, 10] } });
  });

  it('operate mode reports can_operate and its own scope', async () => {
    const { service, prisma } = makeService();
    prisma.local_fields.findMany.mockResolvedValue([
      { local_field_id: 9, name: 'Campo Norte' },
    ]);
    const result = await service.counts({}, operator(9));
    expect(result.viewer).toMatchObject({
      mode: 'operate',
      scope: { level: 'local_field', id: 9 },
      can_operate: true,
      multi_field: false,
    });
    expect(result.todo.oldest).toBeNull();
  });

  it('narrows to local_field_id inside the reach, 403 outside', async () => {
    const { service, prisma } = makeService();
    await service.counts({ local_field_id: 10 }, supervisor());
    expect(prisma.materialOrder.groupBy.mock.calls[0][0].where).toEqual({
      local_field_id: 10,
    });
    await expect(
      service.counts({ local_field_id: 99 }, supervisor()),
    ).rejects.toMatchObject({
      response: { code: 'local_field_scope_violation' },
    });
  });
});

// ---------------------------------------------------------------------------
describe('OrdersService.getByFolio', () => {
  it('club reads its own order by UUID; another club order is 404', async () => {
    const { service, prisma } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(orderRow());
    await expect(
      service.getByFolio(ORDER_ID, club('owner')),
    ).resolves.toMatchObject({
      id: ORDER_ID,
    });
    await expect(
      service.getByFolio(ORDER_ID, club('someone-else')),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('club folio lookup is scoped to own orders', async () => {
    const { service, prisma } = makeService();
    prisma.materialOrder.findMany.mockResolvedValue([{ id: ORDER_ID }]);
    prisma.materialOrder.findUnique.mockResolvedValue(orderRow());
    await service.getByFolio('SOL20260001', club('owner'));
    expect(prisma.materialOrder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { folio_referencia: 'SOL20260001', created_by: 'owner' },
      }),
    );
  });

  it('folio inside the reach resolves; ambiguous → 409', async () => {
    const { service, prisma } = makeService();
    prisma.materialOrder.findMany.mockResolvedValueOnce([{ id: ORDER_ID }]);
    prisma.materialOrder.findUnique.mockResolvedValue(orderRow());
    await expect(
      service.getByFolio('SOL20260001', supervisor()),
    ).resolves.toMatchObject({ id: ORDER_ID });

    prisma.materialOrder.findMany.mockResolvedValueOnce([
      { id: 'a' },
      { id: 'b' },
    ]);
    await expect(
      service.getByFolio('SOL20260001', supervisor()),
    ).rejects.toMatchObject({
      response: { code: 'MATERIALS_ORDER_FOLIO_AMBIGUOUS' },
    });
  });

  it('an order outside the reach is 404 for operators and supervisors', async () => {
    const { service, prisma } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(
      orderRow({ local_field_id: 50 }),
    );
    await expect(
      service.getByFolio(ORDER_ID, operator(9)),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.getByFolio(ORDER_ID, supervisor()),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('returns stage, actors, stock_today, collection preview and viewer while en_revision', async () => {
    const { service, prisma } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(orderRow());
    prisma.users.findMany.mockResolvedValue([
      {
        user_id: 'owner',
        name: 'Ana',
        paternal_last_name: 'Pérez',
        maternal_last_name: 'Ruiz',
      },
    ]);
    withAccount(prisma);
    prisma.materialConfig.findUnique.mockResolvedValue({
      pickup_address: 'Oficina central',
    });

    const dto = await service.getByFolio(ORDER_ID, operator(9));

    expect(dto.stage).toBe('review');
    expect(dto.actors).toEqual({
      created: { user_id: 'owner', name: 'Ana Pérez Ruiz' },
      approved: null,
      validated: null,
      delivered: null,
      cancelled: null,
      refund_done: null,
    });
    expect(dto.lines[0]).toMatchObject({
      stock_today: 12,
      product: { category_label: 'Uniformes' },
    });
    expect(dto.collection_preview).toEqual({
      account: {
        bank_name: 'BBVA',
        account_holder: 'Campo Norte',
        clabe: CLABE,
        source: 'field',
      },
      pickup_address: 'Oficina central',
    });
    expect(dto.viewer).toEqual({
      can_operate: true,
      operator_field_name: 'Campo Norte',
    });
    expect(prisma.users.findMany).toHaveBeenCalledTimes(1);
  });

  it('supervisor sees can_operate=false; no stock or preview once approved', async () => {
    const { service, prisma } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(
      orderRow({ estado: 'aprobada' }),
    );
    prisma.materialComprobante.count.mockResolvedValue(1);
    const dto = await service.getByFolio(ORDER_ID, supervisor());
    expect(dto.stage).toBe('receipt');
    expect(dto.viewer?.can_operate).toBe(false);
    expect(dto.collection_preview).toBeNull();
    expect(dto.lines[0].stock_today).toBeNull();
  });
});

// ---------------------------------------------------------------------------
describe('OrdersService territory on every mutation', () => {
  type Call = (s: OrdersService, actor: MaterialsActor) => Promise<unknown>;
  const mutations: Array<[string, Call]> = [
    [
      'patchLine',
      (s, a) =>
        s.patchLine(ORDER_ID, LINE_A, { disponibilidad: 'disponible' }, a),
    ],
    [
      'bulkPatchLines',
      (s, a) =>
        s.bulkPatchLines(
          ORDER_ID,
          { lines: [{ line_id: LINE_A, disponibilidad: 'disponible' }] },
          a,
        ),
    ],
    ['approve', (s, a) => s.approve(ORDER_ID, a)],
    [
      'cancel',
      (s, a) => s.cancel(ORDER_ID, { cancel_reason: 'Motivo largo ok' }, a),
    ],
    ['deliver', (s, a) => s.deliver(ORDER_ID, a)],
    ['refundDone', (s, a) => s.refundDone(ORDER_ID, a)],
  ];

  it.each(mutations)(
    '%s: another field → 404, nothing written',
    async (_n, call) => {
      const { service, prisma } = makeService();
      prisma.materialOrder.findUnique.mockResolvedValue(
        orderRow({ local_field_id: 50 }),
      );
      await expect(call(service, operator(9))).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.materialOrder.update).not.toHaveBeenCalled();
    },
  );

  it.each(mutations)(
    '%s: supervisor → 403 MATERIALS_SUPERVISE_ONLY, nothing written',
    async (_n, call) => {
      const { service, prisma } = makeService();
      prisma.materialOrder.findUnique.mockResolvedValue(orderRow());
      await expect(call(service, supervisor())).rejects.toEqual(
        permissionDenied('MATERIALS_SUPERVISE_ONLY'),
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.materialOrder.update).not.toHaveBeenCalled();
    },
  );

  it('super-admin operates on any field', async () => {
    const { service, prisma, tx } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(
      orderRow({ estado: 'pagada', local_field_id: 50 }),
    );
    prisma.materialOrder.update.mockResolvedValue(
      orderRow({ estado: 'entregada' }),
    );
    await expect(
      service.deliver(ORDER_ID, superAdmin()),
    ).resolves.toBeDefined();
    expect(tx.materialOrder.update).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
describe('OrdersService lines', () => {
  const twoLines = () =>
    orderRow({
      lines: [
        line({ id: LINE_A, qty: 3 }),
        line({ id: LINE_B, qty: 2, product_id: 'p2' }),
      ],
    });

  it('bulk: resolves all lines in one transaction and recomputes totals once', async () => {
    const { service, prisma, tx } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(twoLines());
    tx.materialOrderLine.findMany.mockResolvedValue([
      { line_total_centavos: 3000 },
      { line_total_centavos: 1000 },
    ]);
    tx.materialOrder.update.mockResolvedValue(twoLines());

    await service.bulkPatchLines(
      ORDER_ID,
      {
        lines: [
          { line_id: LINE_A, disponibilidad: 'disponible' },
          { line_id: LINE_B, disponibilidad: 'parcial', qty_disponible: 1 },
        ],
      },
      operator(9),
    );

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.materialOrderLine.update).toHaveBeenCalledTimes(2);
    expect(tx.materialOrderLine.update).toHaveBeenCalledWith({
      where: { id: LINE_B },
      data: {
        disponibilidad: 'parcial',
        qty_disponible: 1,
        line_total_centavos: 1000,
      },
    });
    expect(tx.materialOrder.update).toHaveBeenCalledTimes(1);
    expect(tx.materialOrder.update.mock.calls[0][0].data).toEqual({
      subtotal_centavos: 4000,
      total_centavos: 4500, // + stored shipping 500
    });
  });

  it('bulk: same per-line rules as the single route', async () => {
    const { service, prisma } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(twoLines());

    await expect(
      service.bulkPatchLines(
        ORDER_ID,
        { lines: [{ line_id: LINE_A, disponibilidad: 'parcial' }] },
        operator(9),
      ),
    ).rejects.toMatchObject({ response: { code: 'qty_disponible_required' } });
    await expect(
      service.bulkPatchLines(
        ORDER_ID,
        {
          lines: [
            { line_id: LINE_A, disponibilidad: 'parcial', qty_disponible: 9 },
          ],
        },
        operator(9),
      ),
    ).rejects.toMatchObject({
      response: { code: 'qty_disponible_out_of_range' },
    });
    await expect(
      service.bulkPatchLines(
        ORDER_ID,
        {
          lines: [
            {
              line_id: '33333333-3333-4333-8333-333333333333',
              disponibilidad: 'agotado',
            },
          ],
        },
        operator(9),
      ),
    ).rejects.toMatchObject({ response: { code: 'line_not_found' } });
    await expect(
      service.bulkPatchLines(
        ORDER_ID,
        {
          lines: [
            { line_id: LINE_A, disponibilidad: 'agotado' },
            { line_id: LINE_A, disponibilidad: 'disponible' },
          ],
        },
        operator(9),
      ),
    ).rejects.toMatchObject({ response: { code: 'duplicate_line_id' } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('bulk: lines are frozen once the order is approved', async () => {
    const { service, prisma } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(
      orderRow({ estado: 'aprobada' }),
    );
    await expect(
      service.bulkPatchLines(
        ORDER_ID,
        { lines: [{ line_id: LINE_A, disponibilidad: 'agotado' }] },
        operator(9),
      ),
    ).rejects.toMatchObject({ response: { code: 'lines_frozen' } });
  });
});

// ---------------------------------------------------------------------------
describe('OrdersService.createOrder shipping (D10)', () => {
  const dto = (entrega: 'recoger' | 'envio') => ({
    club_section_id: 5,
    entrega,
    lines: [{ product_id: 'p1', qty: 2 }],
  });

  function arrange() {
    const ctx = makeService();
    ctx.prisma.club_sections.findUnique.mockResolvedValue({
      club_section_id: 5,
      clubs: { local_field_id: 9 },
    });
    ctx.prisma.materialProduct.findMany.mockResolvedValue([
      { id: 'p1', price_centavos: 1000, active: true },
    ]);
    ctx.prisma.materialConfig.findUnique.mockResolvedValue({
      envio_centavos_default: 800,
    });
    ctx.tx.materialOrder.create.mockImplementation(async ({ data }) =>
      orderRow({
        envio_centavos: data.envio_centavos,
        total_centavos: data.total_centavos,
        step_since: data.step_since,
      }),
    );
    return ctx;
  }

  it('pickup freezes shipping at 0 and does not read the default', async () => {
    const { service, prisma, tx } = arrange();
    await service.createOrder(dto('recoger'), 'owner');
    const data = tx.materialOrder.create.mock.calls[0][0].data;
    expect(data.envio_centavos).toBe(0);
    expect(data.total_centavos).toBe(2000);
    expect(prisma.materialConfig.findUnique).not.toHaveBeenCalled();
  });

  it('home delivery freezes the field default', async () => {
    const { service, tx } = arrange();
    await service.createOrder(dto('envio'), 'owner');
    const data = tx.materialOrder.create.mock.calls[0][0].data;
    expect(data.envio_centavos).toBe(800);
    expect(data.total_centavos).toBe(2800);
  });

  it('writes step_since = created_at', async () => {
    const { service, tx } = arrange();
    await service.createOrder(dto('envio'), 'owner');
    const data = tx.materialOrder.create.mock.calls[0][0].data;
    expect(data.step_since).toBeInstanceOf(Date);
    expect(data.step_since).toBe(data.created_at);
  });
});

// ---------------------------------------------------------------------------
describe('OrdersService.approve (D9, D10)', () => {
  const resolved = () =>
    orderRow({
      envio_centavos: 500,
      subtotal_centavos: 3000,
      total_centavos: 3500,
      lines: [line({ disponibilidad: 'disponible', qty_disponible: 3 })],
    });

  it('without a collection account → 422 and nothing is written', async () => {
    const { service, prisma, stock } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(resolved());
    await expect(service.approve(ORDER_ID, operator(9))).rejects.toMatchObject({
      response: {
        code: 'MATERIALS_COLLECTION_ACCOUNT_MISSING',
        statusCode: 422,
      },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(stock.decrementForApproval).not.toHaveBeenCalled();
  });

  it('an account with a CLABE that is not 18 digits is missing too', async () => {
    const { service, prisma } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(resolved());
    prisma.field_payment_order_configs.findMany.mockResolvedValue([
      {
        local_field_id: 9,
        active: true,
        bank_name: 'BBVA',
        bank_holder: 'X',
        bank_clabe: '1234',
      },
    ]);
    await expect(service.approve(ORDER_ID, operator(9))).rejects.toMatchObject({
      response: { code: 'MATERIALS_COLLECTION_ACCOUNT_MISSING' },
    });
  });

  it('unresolved lines are refused before the account is looked up', async () => {
    const { service, prisma } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(
      orderRow({ lines: [line()] }),
    );
    await expect(service.approve(ORDER_ID, operator(9))).rejects.toMatchObject({
      response: { code: 'unresolved_lines' },
    });
    expect(prisma.field_payment_order_configs.findMany).not.toHaveBeenCalled();
  });

  it('keeps the shipping stored at creation, snapshots the account and moves step_since', async () => {
    const { service, prisma, tx, stock } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(resolved());
    withAccount(prisma);
    // The field default changed after the club saw its total: it must NOT be read.
    prisma.materialConfig.findUnique.mockResolvedValue({
      pickup_address: 'Oficina central',
      envio_centavos_default: 9999,
    });
    tx.materialOrder.update.mockResolvedValue(orderRow({ estado: 'aprobada' }));

    const dto = await service.approve(ORDER_ID, operator(9));

    expect(stock.decrementForApproval).toHaveBeenCalledTimes(1);
    const data = tx.materialOrder.update.mock.calls[0][0].data;
    expect(data).toMatchObject({
      estado: 'aprobada',
      approved_by: 'op1',
      subtotal_centavos: 3000,
      total_centavos: 3500,
      bank_name: 'BBVA',
      account_holder: 'Campo Norte',
      bank_account_clabe: CLABE,
      pickup_address: 'Oficina central',
    });
    expect(data).not.toHaveProperty('envio_centavos');
    expect(data.step_since).toBeInstanceOf(Date);
    expect(data.step_since).toBe(data.approved_at);
    expect(dto.stage).toBe('waiting_club');
  });
});

// ---------------------------------------------------------------------------
describe('OrdersService.cancel', () => {
  it('operator needs a trimmed reason of at least 10 characters', async () => {
    const { service, prisma } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(orderRow());
    await expect(
      service.cancel(ORDER_ID, { cancel_reason: '  corto   ' }, operator(9)),
    ).rejects.toMatchObject({
      response: { code: 'MATERIALS_CANCEL_REASON_TOO_SHORT', statusCode: 400 },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('operator with 10 characters cancels and moves step_since', async () => {
    const { service, prisma, tx } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(orderRow());
    tx.materialOrder.update.mockResolvedValue(
      orderRow({ estado: 'cancelada' }),
    );
    await service.cancel(
      ORDER_ID,
      { cancel_reason: '0123456789' },
      operator(9),
    );
    const data = tx.materialOrder.update.mock.calls[0][0].data;
    expect(data).toMatchObject({
      estado: 'cancelada',
      cancelled_by: 'op1',
      cancel_reason: '0123456789',
    });
    expect(data.step_since).toBe(data.cancelled_at);
  });

  it('club cancels its own en_revision order with a 1 character reason', async () => {
    const { service, prisma, tx } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(orderRow());
    tx.materialOrder.update.mockResolvedValue(
      orderRow({ estado: 'cancelada' }),
    );
    await expect(
      service.cancel(ORDER_ID, { cancel_reason: 'x' }, club('owner')),
    ).resolves.toBeDefined();
  });

  it('the board of the section reads the order but cannot cancel it (403)', async () => {
    const { service, prisma } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(orderRow());
    await expect(
      service.cancel(ORDER_ID, { cancel_reason: 'x' }, club('treasurer', 5)),
    ).rejects.toMatchObject({ response: { code: 'order_access_denied' } });
    expect(prisma.materialOrder.update).not.toHaveBeenCalled();
    await expect(
      service.cancel(ORDER_ID, { cancel_reason: 'x' }, club('treasurer', 6)),
    ).rejects.toMatchObject({ response: { code: 'order_not_found' } });
  });

  it("club cannot cancel another club's order (404) nor an approved one (403)", async () => {
    const { service, prisma } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(orderRow());
    await expect(
      service.cancel(ORDER_ID, { cancel_reason: 'x' }, club('intruder')),
    ).rejects.toBeInstanceOf(NotFoundException);

    prisma.materialOrder.findUnique.mockResolvedValue(
      orderRow({ estado: 'aprobada' }),
    );
    await expect(
      service.cancel(ORDER_ID, { cancel_reason: 'x' }, club('owner')),
    ).rejects.toMatchObject({ response: { code: 'cancel_forbidden' } });
  });

  it('cancelling a paid order restores stock and flags the refund', async () => {
    const { service, prisma, tx, stock } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(
      orderRow({ estado: 'pagada' }),
    );
    tx.materialOrder.update.mockResolvedValue(
      orderRow({ estado: 'cancelada', refund_pending: true }),
    );
    await service.cancel(
      ORDER_ID,
      { cancel_reason: 'Pedido duplicado por error' },
      operator(9),
    );
    expect(stock.restoreForCancel).toHaveBeenCalledTimes(1);
    expect(tx.materialOrder.update.mock.calls[0][0].data.refund_pending).toBe(
      true,
    );
  });
});

// ---------------------------------------------------------------------------
describe('OrdersService.deliver and refundDone', () => {
  it('deliver writes step_since with delivered_at', async () => {
    const { service, prisma } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(
      orderRow({ estado: 'pagada' }),
    );
    prisma.materialOrder.update.mockResolvedValue(
      orderRow({ estado: 'entregada' }),
    );
    await service.deliver(ORDER_ID, operator(9));
    const data = prisma.materialOrder.update.mock.calls[0][0].data;
    expect(data).toMatchObject({ estado: 'entregada', delivered_by: 'op1' });
    expect(data.step_since).toBe(data.delivered_at);
  });

  it('refund-done records who and when and clears the pending flag', async () => {
    const { service, prisma } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(
      orderRow({ estado: 'cancelada', refund_pending: true }),
    );
    prisma.materialOrder.update.mockResolvedValue(
      orderRow({ estado: 'cancelada', refund_pending: false }),
    );
    await service.refundDone(ORDER_ID, operator(9));
    const data = prisma.materialOrder.update.mock.calls[0][0].data;
    expect(data).toMatchObject({
      refund_pending: false,
      refund_done_by: 'op1',
    });
    expect(data.refund_done_at).toBeInstanceOf(Date);
  });

  it.each([
    ['not cancelled', { estado: 'pagada', refund_pending: false }],
    [
      'cancelled without a refund',
      { estado: 'cancelada', refund_pending: false },
    ],
  ])(
    'refund-done on an order %s → 422 MATERIALS_REFUND_NOT_PENDING',
    async (_l, over) => {
      const { service, prisma } = makeService();
      prisma.materialOrder.findUnique.mockResolvedValue(orderRow(over));
      await expect(
        service.refundDone(ORDER_ID, operator(9)),
      ).rejects.toMatchObject({
        response: { code: 'MATERIALS_REFUND_NOT_PENDING', statusCode: 422 },
      });
      expect(prisma.materialOrder.update).not.toHaveBeenCalled();
    },
  );
});
