import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from './config.service';
import { buildMaterialsActor } from '../shared/materials-actor';
import { ErrorCode } from '../../common/errors/error-codes';

describe('ConfigService.listForScope', () => {
  const findMany = jest.fn();
  const service = new ConfigService({
    materialConfig: { findMany },
  } as never);

  beforeEach(() => {
    findMany.mockReset();
    findMany.mockResolvedValue([]);
  });

  it('lists every config when the actor is unscoped', async () => {
    await service.listForScope(undefined);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: { local_field_id: 'asc' },
      }),
    );
    expect(findMany.mock.calls[0][0].where).toBeUndefined();
  });

  it('filters union/division lists to the resolved local_field ids', async () => {
    await service.listForScope([8, 9]);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { local_field_id: { in: [8, 9] } },
      }),
    );
  });

  it('returns no rows when the territory has no local fields', async () => {
    await expect(service.listForScope([])).resolves.toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe('ConfigService.upsert (K2) and get (K3)', () => {
  const CLABE = '012345678901234567';
  const operator = (lf = 9) =>
    buildMaterialsActor('op', { level: 'local_field', localFieldId: lf });
  const supervisor = () =>
    buildMaterialsActor('sv', { level: 'union', unionId: 2 }, [9, 10]);

  function build(existing: Record<string, unknown> | null = null) {
    const prisma = {
      local_fields: {
        findUnique: jest.fn().mockResolvedValue({ local_field_id: 9 }),
      },
      materialConfig: {
        findUnique: jest.fn().mockResolvedValue(existing),
        findMany: jest.fn().mockResolvedValue(existing ? [existing] : []),
        upsert: jest.fn().mockResolvedValue({ local_field_id: 9 }),
      },
      field_payment_order_configs: {
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    return { prisma, service: new ConfigService(prisma as never) };
  }

  const fullOverride = {
    local_field_id: 9,
    use_own_account: false,
    bank_name: 'BBVA',
    account_holder: 'Campo',
    bank_account_clabe: CLABE,
  };

  it('use_own_account = true needs the three bank fields after the update', async () => {
    const { service, prisma } = build(null);
    await expect(
      service.upsert(9, { use_own_account: true }, 'u1', operator()),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.upsert(
        9,
        { use_own_account: true, bank_name: 'BBVA', account_holder: 'Campo' },
        'u1',
        operator(),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.materialConfig.upsert).not.toHaveBeenCalled();
  });

  it('use_own_account = true is valid when the stored row already completes it', async () => {
    const { service, prisma } = build(fullOverride);
    await service.upsert(9, { use_own_account: true }, 'u1', operator());
    expect(
      prisma.materialConfig.upsert.mock.calls[0][0].update.use_own_account,
    ).toBe(true);
  });

  it('accepts the three fields sent together with the switch', async () => {
    const { service, prisma } = build(null);
    await service.upsert(
      9,
      {
        use_own_account: true,
        bank_name: 'BBVA',
        account_holder: 'Campo',
        bank_account_clabe: CLABE,
      },
      'u1',
      operator(),
    );
    const args = prisma.materialConfig.upsert.mock.calls[0][0];
    expect(args.create.use_own_account).toBe(true);
    expect(args.create.bank_account_clabe).toBe(CLABE);
  });

  it('clearing a bank field while the override is on is refused', async () => {
    const { service } = build({ ...fullOverride, use_own_account: true });
    await expect(
      service.upsert(9, { bank_account_clabe: null }, 'u1', operator()),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('«Quitar cuenta» switches off and nulls the three fields', async () => {
    const { service, prisma } = build({
      ...fullOverride,
      use_own_account: true,
    });
    await service.upsert(
      9,
      {
        use_own_account: false,
        bank_name: null,
        account_holder: null,
        bank_account_clabe: null,
      },
      'u1',
      operator(),
    );
    const update = prisma.materialConfig.upsert.mock.calls[0][0].update;
    expect(update).toMatchObject({
      use_own_account: false,
      bank_name: null,
      account_holder: null,
      bank_account_clabe: null,
    });
  });

  it('supervisor → 403 MATERIALS_SUPERVISE_ONLY, nothing written', async () => {
    const { service, prisma } = build(null);
    await expect(
      service.upsert(9, { pickup_address: 'x' }, 'u1', supervisor()),
    ).rejects.toMatchObject({ code: ErrorCode.MATERIALS_SUPERVISE_ONLY });
    expect(prisma.materialConfig.upsert).not.toHaveBeenCalled();
  });

  it('operator of another field → 404, nothing written', async () => {
    const { service, prisma } = build(null);
    await expect(
      service.upsert(10, { pickup_address: 'x' }, 'u1', operator(9)),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.materialConfig.upsert).not.toHaveBeenCalled();
  });

  it('get exposes the effective account and its source', async () => {
    const { service, prisma } = build({
      ...fullOverride,
      use_own_account: true,
    });
    prisma.materialConfig.findUnique.mockResolvedValue({
      ...fullOverride,
      use_own_account: true,
      envio_centavos_default: 500,
      pickup_address: null,
      delivery_options: [],
      updated_at: null,
    });
    const result = await service.get(9);
    expect(result).toMatchObject({
      account_source: 'materials',
      use_own_account: true,
      bank_name: 'BBVA',
      bank_account_clabe: CLABE,
      envio_centavos_default: 500,
    });
  });

  it('get falls back to the field instructions (source field)', async () => {
    const { service, prisma } = build(null);
    prisma.field_payment_order_configs.findMany.mockResolvedValue([
      {
        local_field_id: 9,
        active: true,
        bank_name: 'Santander',
        bank_holder: 'Campo Nueve',
        bank_clabe: '0123 4567 8901 2345 67',
      },
    ]);
    const result = await service.get(9);
    expect(result).toMatchObject({
      account_source: 'field',
      use_own_account: false,
      bank_name: 'Santander',
      account_holder: 'Campo Nueve',
      bank_account_clabe: CLABE,
    });
  });

  it('get with no account at all: nulls and source null', async () => {
    const { service } = build(null);
    expect(await service.get(9)).toMatchObject({
      account_source: null,
      bank_name: null,
      bank_account_clabe: null,
      envio_centavos_default: 0,
    });
  });
});
