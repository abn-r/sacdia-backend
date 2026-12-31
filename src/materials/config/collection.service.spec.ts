import { ForbiddenException } from '@nestjs/common';
import { CollectionService } from './collection.service';
import { buildMaterialsActor } from '../shared/materials-actor';
import { ErrorCode } from '../../common/errors/error-codes';

const CLABE = '012345678901234567';
const T1 = new Date('2026-11-01T10:00:00Z');
const T2 = new Date('2026-12-01T10:00:00Z');

const operator = (lf = 9) =>
  buildMaterialsActor('op', { level: 'local_field', localFieldId: lf });
const superAdmin = () => buildMaterialsActor('sa', { level: 'all' });
const supervisor = () =>
  buildMaterialsActor('sv', { level: 'union', unionId: 2 }, [9, 10, 11]);
const club = () => buildMaterialsActor('c', { level: 'open' });

const fields = [
  { local_field_id: 9, name: 'Campo Nueve', abbreviation: 'CN' },
  { local_field_id: 10, name: 'Campo Diez', abbreviation: 'CD' },
  { local_field_id: 11, name: 'Campo Once', abbreviation: 'CO' },
];

function build() {
  const prisma = {
    local_fields: { findMany: jest.fn().mockResolvedValue(fields) },
    materialConfig: { findMany: jest.fn().mockResolvedValue([]) },
    field_payment_order_configs: { findMany: jest.fn().mockResolvedValue([]) },
    materialOrder: { groupBy: jest.fn().mockResolvedValue([]) },
  };
  return { prisma, service: new CollectionService(prisma as never) };
}

const fieldRow = (id: number, over: Record<string, unknown> = {}) => ({
  local_field_id: id,
  active: true,
  bank_name: 'Santander',
  bank_holder: 'Campo',
  bank_clabe: '0123 4567 8901 2345 67',
  modified_at: T2,
  ...over,
});

const configRow = (id: number, over: Record<string, unknown> = {}) => ({
  local_field_id: id,
  use_own_account: false,
  bank_name: null,
  account_holder: null,
  bank_account_clabe: null,
  envio_centavos_default: 0,
  pickup_address: null,
  updated_at: T1,
  ...over,
});

describe('CollectionService.list (K1)', () => {
  it('club → 403 MATERIALS_PANEL_SCOPE_REQUIRED', async () => {
    const { service, prisma } = build();
    await expect(service.list(club(), undefined, true)).rejects.toMatchObject({
      code: ErrorCode.MATERIALS_PANEL_SCOPE_REQUIRED,
    });
    expect(prisma.local_fields.findMany).not.toHaveBeenCalled();
  });

  it('lists every field of the reach, also the ones without rows, missing first', async () => {
    const { service, prisma } = build();
    prisma.field_payment_order_configs.findMany.mockResolvedValue([
      fieldRow(10),
    ]);
    const result = await service.list(supervisor(), undefined, true);

    expect(prisma.local_fields.findMany.mock.calls[0][0].where).toEqual({
      local_field_id: { in: [9, 10, 11] },
    });
    expect(result.map((r) => r.local_field.local_field_id)).toEqual([
      9, 11, 10,
    ]);
    expect(result.map((r) => r.account_status)).toEqual([
      'missing',
      'missing',
      'ready',
    ]);
    expect(result[0]).toMatchObject({
      account: null,
      field_account: null,
      materials_account: null,
      use_own_account: false,
      envio_centavos_default: 0,
      pickup_address: null,
      updated_at: null,
    });
  });

  it('runs four queries whatever the number of fields', async () => {
    const { service, prisma } = build();
    await service.list(supervisor(), undefined, true);
    expect(prisma.local_fields.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.materialConfig.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.field_payment_order_configs.findMany).toHaveBeenCalledTimes(
      1,
    );
    expect(prisma.materialOrder.groupBy).toHaveBeenCalledTimes(1);
  });

  it('orders_in_review counts the en_revision orders of each field', async () => {
    const { service, prisma } = build();
    prisma.materialOrder.groupBy.mockResolvedValue([
      { local_field_id: 10, _count: { _all: 4 } },
    ]);
    const result = await service.list(supervisor(), undefined, true);
    expect(prisma.materialOrder.groupBy.mock.calls[0][0].where).toEqual({
      local_field_id: { in: [9, 10, 11] },
      estado: 'en_revision',
    });
    const byId = new Map(
      result.map((r) => [r.local_field.local_field_id, r.orders_in_review]),
    );
    expect(byId.get(10)).toBe(4);
    expect(byId.get(9)).toBe(0);
  });

  it('field_account.clabe is the full digits for whoever configures the field', async () => {
    const { service, prisma } = build();
    prisma.local_fields.findMany.mockResolvedValue([fields[0]]);
    prisma.field_payment_order_configs.findMany.mockResolvedValue([
      fieldRow(9),
    ]);
    const [item] = await service.list(operator(9), undefined, true);
    expect(item.field_account?.clabe).toBe('012345678901234567');
    // Holding the permission is not enough without operating the field.
    const [noPerm] = await service.list(operator(9), undefined, false);
    expect(noPerm.field_account?.clabe).toBeNull();
  });

  it('field_account.clabe is null for whoever cannot configure', async () => {
    const { service, prisma } = build();
    prisma.field_payment_order_configs.findMany.mockResolvedValue([
      fieldRow(10),
    ]);
    const result = await service.list(supervisor(), undefined, true);
    const row = result.find((r) => r.local_field.local_field_id === 10);
    expect(row?.field_account?.clabe).toBeNull();
    expect(row?.field_account?.clabe_masked).toBe('•••• 4567');
  });

  it('source field: the field instructions, CLABE normalised', async () => {
    const { service, prisma } = build();
    prisma.local_fields.findMany.mockResolvedValue([fields[0]]);
    prisma.field_payment_order_configs.findMany.mockResolvedValue([
      fieldRow(9),
    ]);
    const [item] = await service.list(operator(9), undefined, true);
    expect(item.account).toEqual({
      source: 'field',
      bank_name: 'Santander',
      account_holder: 'Campo',
      clabe: CLABE,
      updated_at: T2.toISOString(),
    });
    expect(item.field_account).toMatchObject({
      usable: true,
      clabe_masked: '•••• 4567',
    });
  });

  it('source materials: the override wins and is shown to the operator', async () => {
    const { service, prisma } = build();
    prisma.local_fields.findMany.mockResolvedValue([fields[0]]);
    prisma.field_payment_order_configs.findMany.mockResolvedValue([
      fieldRow(9),
    ]);
    prisma.materialConfig.findMany.mockResolvedValue([
      configRow(9, {
        use_own_account: true,
        bank_name: 'BBVA',
        account_holder: 'Tesorería',
        bank_account_clabe: '999999999999999999',
        envio_centavos_default: 700,
        pickup_address: 'Oficina',
      }),
    ]);
    const [item] = await service.list(operator(9), undefined, true);
    expect(item.account).toMatchObject({
      source: 'materials',
      bank_name: 'BBVA',
      clabe: '999999999999999999',
      updated_at: T1.toISOString(),
    });
    expect(item.materials_account).toEqual({
      bank_name: 'BBVA',
      account_holder: 'Tesorería',
      clabe: '999999999999999999',
    });
    expect(item).toMatchObject({
      use_own_account: true,
      envio_centavos_default: 700,
      pickup_address: 'Oficina',
      viewer: { can_configure: true },
    });
  });

  it('masks the CLABE and hides the override for actors who cannot configure', async () => {
    const { service, prisma } = build();
    prisma.field_payment_order_configs.findMany.mockResolvedValue([
      fieldRow(9),
    ]);
    prisma.materialConfig.findMany.mockResolvedValue([
      configRow(10, {
        use_own_account: true,
        bank_name: 'BBVA',
        account_holder: 'Tesorería',
        bank_account_clabe: '999999999999999999',
      }),
    ]);
    const result = await service.list(supervisor(), undefined, true);
    const byId = new Map(result.map((r) => [r.local_field.local_field_id, r]));

    expect(byId.get(9)?.account?.clabe).toBe('•••• 4567');
    expect(byId.get(10)?.account?.clabe).toBe('•••• 9999');
    expect(byId.get(10)?.materials_account).toBeNull();
    expect(byId.get(9)?.viewer.can_configure).toBe(false);
    expect(byId.get(10)?.viewer.can_configure).toBe(false);
  });

  it('can_configure needs the permission AND operating that field', async () => {
    const { service, prisma } = build();
    prisma.local_fields.findMany.mockResolvedValue([fields[0]]);
    prisma.field_payment_order_configs.findMany.mockResolvedValue([
      fieldRow(9),
    ]);
    const asOperatorNoPermission = await service.list(
      operator(9),
      undefined,
      false,
    );
    expect(asOperatorNoPermission[0].viewer.can_configure).toBe(false);
    expect(asOperatorNoPermission[0].account?.clabe).toBe('•••• 4567');

    const all = await service.list(superAdmin(), undefined, true);
    expect(all.every((r) => r.viewer.can_configure)).toBe(true);
  });

  it('field_account.usable = false when the stored CLABE is not 18 digits', async () => {
    const { service, prisma } = build();
    prisma.local_fields.findMany.mockResolvedValue([fields[0]]);
    prisma.field_payment_order_configs.findMany.mockResolvedValue([
      fieldRow(9, { bank_clabe: '1234 5678' }),
    ]);
    const [item] = await service.list(operator(9), undefined, true);
    expect(item.account_status).toBe('missing');
    expect(item.account).toBeNull();
    expect(item.field_account).toMatchObject({
      usable: false,
      clabe_masked: '•••• 5678',
    });
  });

  it('super-admin without a filter lists active fields', async () => {
    const { service, prisma } = build();
    await service.list(superAdmin(), undefined, true);
    expect(prisma.local_fields.findMany.mock.calls[0][0].where).toEqual({
      active: true,
    });
  });

  it('local_field_id narrows inside the reach and outside → 403', async () => {
    const { service, prisma } = build();
    await service.list(supervisor(), 10, true);
    expect(prisma.local_fields.findMany.mock.calls[0][0].where).toEqual({
      local_field_id: 10,
    });
    await expect(service.list(supervisor(), 99, true)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});
