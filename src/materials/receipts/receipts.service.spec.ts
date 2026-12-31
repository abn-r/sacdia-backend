import { NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ReceiptsService } from './receipts.service';
import { RejectComprobanteDto } from './dto/reject-comprobante.dto';
import {
  buildMaterialsActor,
  type MaterialsActor,
} from '../shared/materials-actor';

const ORDER_ID = '3fa85f64-5717-4562-b3fc-2c963f66afa6';
const COMP_ID = '4fa85f64-5717-4562-b3fc-2c963f66afa6';

const operator = (): MaterialsActor =>
  buildMaterialsActor('op1', { level: 'local_field', localFieldId: 9 });
const supervisor = (): MaterialsActor =>
  buildMaterialsActor('sv1', { level: 'union', unionId: 2 }, [9, 10]);
const club = (userId = 'owner'): MaterialsActor =>
  buildMaterialsActor(userId, { level: 'open' });

function comprobante(over: Record<string, unknown> = {}) {
  return {
    id: COMP_ID,
    order_id: ORDER_ID,
    r2_key: 'lf-9/SOL1/x.pdf',
    file_name: 'x.pdf',
    mime_type: 'application/pdf',
    size_bytes: 10,
    monto_centavos: 3500,
    ref_bancaria_declarada: 'REF',
    fecha_pago: null,
    status: 'pendiente',
    uploaded_by: 'owner',
    validated_by: null,
    reject_reason: null,
    created_at: new Date('2026-12-01T10:00:00Z'),
    validated_at: null,
    ...over,
  };
}

function paidOrder() {
  return {
    id: ORDER_ID,
    folio_referencia: 'SOL1',
    estado: 'pagada',
    club_section_id: 5,
    created_by: 'owner',
    approved_by: null,
    validated_by: 'op1',
    delivered_by: null,
    cancelled_by: null,
    subtotal_centavos: 3000,
    envio_centavos: 500,
    total_centavos: 3500,
    entrega: 'envio',
    notas: null,
    cancel_reason: null,
    refund_pending: false,
    bank_name: null,
    bank_account_clabe: null,
    account_holder: null,
    pickup_address: null,
    created_at: new Date(),
    step_since: new Date(),
    refund_done_at: null,
    approved_at: null,
    paid_at: new Date(),
    delivered_at: null,
    cancelled_at: null,
    lines: [],
    _count: { comprobantes: 1 },
  };
}

function makeService() {
  const tx = {
    materialComprobante: {
      update: jest.fn(),
      create: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    materialOrder: { update: jest.fn() },
  };
  const prisma = {
    materialOrder: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
    },
    materialComprobante: {
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
    },
    users: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const storage = {
    upload: jest.fn().mockResolvedValue({ key: 'lf-9/SOL1/x.pdf' }),
    getSignedDownloadUrl: jest.fn().mockResolvedValue('https://signed'),
  };
  const events = { logEvent: jest.fn() };
  const service = new ReceiptsService(
    prisma as never,
    events as never,
    storage as never,
  );
  return { service, prisma, tx, storage };
}

const file = {
  mimetype: 'application/pdf',
  buffer: Buffer.from('x'),
  size: 1,
  originalname: 'x.pdf',
} as never;
const uploadDto = {
  monto_centavos: 3500,
  ref_bancaria_declarada: 'REF',
} as never;

describe('ReceiptsService.upload (O13)', () => {
  const approvedOrder = {
    id: ORDER_ID,
    local_field_id: 9,
    folio_referencia: 'SOL1',
    estado: 'aprobada',
    created_by: 'owner',
    club_section_id: 5,
  };

  it('writes step_since when the order had no pending receipt', async () => {
    const { service, prisma, tx } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(approvedOrder);
    tx.materialComprobante.count.mockResolvedValue(0);
    tx.materialComprobante.create.mockResolvedValue(comprobante());

    await service.upload(ORDER_ID, file, uploadDto, { id: 'owner' });

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.materialOrder.update).toHaveBeenCalledWith({
      where: { id: ORDER_ID },
      data: { step_since: expect.any(Date) },
    });
  });

  it('keeps step_since when another receipt was already pending', async () => {
    const { service, prisma, tx } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(approvedOrder);
    tx.materialComprobante.count.mockResolvedValue(1);
    tx.materialComprobante.create.mockResolvedValue(comprobante());
    await service.upload(ORDER_ID, file, uploadDto, { id: 'owner' });
    expect(tx.materialOrder.update).not.toHaveBeenCalled();
  });

  it('looks a folio up among the uploader own orders only', async () => {
    const { service, prisma, tx } = makeService();
    prisma.materialOrder.findMany.mockResolvedValue([{ id: ORDER_ID }]);
    prisma.materialOrder.findUnique.mockResolvedValue(approvedOrder);
    tx.materialComprobante.create.mockResolvedValue(comprobante());
    await service.upload('SOL1', file, uploadDto, { id: 'owner' });
    expect(prisma.materialOrder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { folio_referencia: 'SOL1', created_by: 'owner' },
      }),
    );
  });

  it('lets the treasury pay any order of its section, by folio too', async () => {
    const { service, prisma, tx } = makeService();
    prisma.materialOrder.findMany.mockResolvedValue([{ id: ORDER_ID }]);
    prisma.materialOrder.findUnique.mockResolvedValue(approvedOrder);
    tx.materialComprobante.create.mockResolvedValue(comprobante());

    await service.upload('SOL1', file, uploadDto, {
      id: 'treasurer',
      payableSectionId: 5,
    });

    expect(prisma.materialOrder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          folio_referencia: 'SOL1',
          OR: [{ created_by: 'treasurer' }, { club_section_id: 5 }],
        },
      }),
    );
    expect(tx.materialComprobante.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ uploaded_by: 'treasurer' }),
    });
  });

  it('refuses the treasury of another section', async () => {
    const { service, prisma } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(approvedOrder);
    await expect(
      service.upload(ORDER_ID, file, uploadDto, {
        id: 'treasurer',
        payableSectionId: 6,
      }),
    ).rejects.toMatchObject({ response: { code: 'order_access_denied' } });
  });

  it("refuses an upload to someone else's order", async () => {
    const { service, prisma } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(approvedOrder);
    await expect(
      service.upload(ORDER_ID, file, uploadDto, { id: 'intruder' }),
    ).rejects.toMatchObject({ response: { code: 'order_access_denied' } });
  });
});

describe('ReceiptsService.list (O10)', () => {
  const order = { id: ORDER_ID, created_by: 'owner', local_field_id: 9 };

  it('adds uploaded_by_name and validated_by_name with one users query', async () => {
    const { service, prisma } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(order);
    prisma.materialComprobante.findMany.mockResolvedValue([
      comprobante({ status: 'rechazado', validated_by: 'op1' }),
      comprobante({ id: 'c2' }),
    ]);
    prisma.users.findMany.mockResolvedValue([
      {
        user_id: 'owner',
        name: 'Ana',
        paternal_last_name: 'Pérez',
        maternal_last_name: null,
      },
      {
        user_id: 'op1',
        name: 'Luis',
        paternal_last_name: 'Gómez',
        maternal_last_name: 'Ruiz',
      },
    ]);

    const { data } = await service.list(ORDER_ID, operator());

    expect(prisma.users.findMany).toHaveBeenCalledTimes(1);
    expect(data[0]).toMatchObject({
      uploaded_by_name: 'Ana Pérez',
      validated_by_name: 'Luis Gómez Ruiz',
    });
    expect(data[1]).toMatchObject({
      uploaded_by_name: 'Ana Pérez',
      validated_by_name: null,
    });
  });

  it('supervisors read inside their reach; outside it is 404', async () => {
    const { service, prisma } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(order);
    await expect(service.list(ORDER_ID, supervisor())).resolves.toEqual({
      data: [],
    });
    prisma.materialOrder.findUnique.mockResolvedValue({
      ...order,
      local_field_id: 50,
    });
    await expect(service.list(ORDER_ID, supervisor())).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.list(ORDER_ID, operator())).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('the club only reads receipts of its own orders', async () => {
    const { service, prisma } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue(order);
    await expect(service.list(ORDER_ID, club('owner'))).resolves.toBeDefined();
    await expect(service.list(ORDER_ID, club('other'))).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('ReceiptsService.approve (O11)', () => {
  it('moves the order to pagada with step_since = paid_at in the same update', async () => {
    const { service, prisma, tx } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue({
      id: ORDER_ID,
      estado: 'aprobada',
      local_field_id: 9,
    });
    prisma.materialComprobante.findFirst
      .mockResolvedValueOnce(comprobante())
      .mockResolvedValueOnce(null);
    tx.materialComprobante.update.mockResolvedValue(
      comprobante({ status: 'aprobado', validated_by: 'op1' }),
    );
    tx.materialOrder.update.mockResolvedValue(paidOrder());

    await service.approve(ORDER_ID, { comprobante_id: COMP_ID }, operator());

    const data = tx.materialOrder.update.mock.calls[0][0].data;
    expect(data).toMatchObject({ estado: 'pagada', validated_by: 'op1' });
    expect(data.step_since).toBe(data.paid_at);
  });

  it.each([
    [
      'supervisor → 403 MATERIALS_SUPERVISE_ONLY',
      supervisor(),
      9,
      'MATERIALS_SUPERVISE_ONLY',
    ],
  ])('%s', async (_l, actor, lf, code) => {
    const { service, prisma } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue({
      id: ORDER_ID,
      estado: 'aprobada',
      local_field_id: lf,
    });
    await expect(
      service.approve(ORDER_ID, { comprobante_id: COMP_ID }, actor),
    ).rejects.toMatchObject({ response: { code } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('another field → 404', async () => {
    const { service, prisma } = makeService();
    prisma.materialOrder.findUnique.mockResolvedValue({
      id: ORDER_ID,
      estado: 'aprobada',
      local_field_id: 50,
    });
    await expect(
      service.approve(ORDER_ID, { comprobante_id: COMP_ID }, operator()),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('ReceiptsService.reject (O12)', () => {
  const dto = {
    comprobante_id: COMP_ID,
    reject_reason: 'No coincide el monto',
  };

  function arrange(estado: string) {
    const ctx = makeService();
    ctx.prisma.materialOrder.findUnique.mockResolvedValue({
      id: ORDER_ID,
      estado,
      local_field_id: 9,
    });
    ctx.prisma.materialComprobante.findFirst.mockResolvedValue(comprobante());
    ctx.tx.materialComprobante.update.mockResolvedValue(
      comprobante({ status: 'rechazado', validated_by: 'op1' }),
    );
    return ctx;
  }

  it.each(['cancelada', 'pagada', 'en_revision', 'entregada'])(
    'order in %s → 422 state_machine_violation, nothing written',
    async (estado) => {
      const { service, prisma } = arrange(estado);
      await expect(
        service.reject(ORDER_ID, dto, operator()),
      ).rejects.toMatchObject({
        response: { code: 'state_machine_violation' },
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it('writes step_since when no pending receipt is left', async () => {
    const { service, tx } = arrange('aprobada');
    tx.materialComprobante.count.mockResolvedValue(0);
    await service.reject(ORDER_ID, dto, operator());
    expect(tx.materialOrder.update).toHaveBeenCalledWith({
      where: { id: ORDER_ID },
      data: { step_since: expect.any(Date) },
    });
  });

  it('keeps step_since while another receipt is pending', async () => {
    const { service, tx } = arrange('aprobada');
    tx.materialComprobante.count.mockResolvedValue(1);
    await service.reject(ORDER_ID, dto, operator());
    expect(tx.materialOrder.update).not.toHaveBeenCalled();
  });

  it('supervisor → 403 MATERIALS_SUPERVISE_ONLY', async () => {
    const { service } = arrange('aprobada');
    await expect(
      service.reject(ORDER_ID, dto, supervisor()),
    ).rejects.toMatchObject({
      response: { code: 'MATERIALS_SUPERVISE_ONLY' },
    });
  });

  it('another field → 404', async () => {
    const { service, prisma } = arrange('aprobada');
    prisma.materialOrder.findUnique.mockResolvedValue({
      id: ORDER_ID,
      estado: 'aprobada',
      local_field_id: 50,
    });
    await expect(
      service.reject(ORDER_ID, dto, operator()),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('RejectComprobanteDto', () => {
  const run = async (reject_reason: unknown) => {
    const instance = plainToInstance(RejectComprobanteDto, {
      comprobante_id: COMP_ID,
      reject_reason,
    });
    return { instance, errors: await validate(instance) };
  };

  it('rejects a reason under 5 characters (also after trimming)', async () => {
    expect((await run('abcd')).errors).not.toHaveLength(0);
    expect((await run('   ab   ')).errors).not.toHaveLength(0);
    expect((await run('')).errors).not.toHaveLength(0);
  });

  it('rejects a reason over 500 characters', async () => {
    expect((await run('x'.repeat(501))).errors).not.toHaveLength(0);
  });

  it('accepts 5..500 and stores it trimmed', async () => {
    const { instance, errors } = await run('  Monto no coincide  ');
    expect(errors).toHaveLength(0);
    expect(instance.reject_reason).toBe('Monto no coincide');
    expect((await run('x'.repeat(500))).errors).toHaveLength(0);
  });
});
