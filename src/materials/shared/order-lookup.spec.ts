import { NotFoundException } from '@nestjs/common';
import { buildMaterialsActor } from './materials-actor';
import { lookupScopeFor, resolveOrderId } from './order-lookup';

const UUID = '3fa85f64-5717-4562-b3fc-2c963f66afa6';

describe('resolveOrderId', () => {
  const prisma = { materialOrder: { findMany: jest.fn() } };

  beforeEach(() => jest.clearAllMocks());

  it('returns a UUID as is, without querying', async () => {
    await expect(
      resolveOrderId(
        prisma as never,
        { kind: 'reach', localFieldIds: [1] },
        UUID,
      ),
    ).resolves.toBe(UUID);
    expect(prisma.materialOrder.findMany).not.toHaveBeenCalled();
  });

  it('finds a folio inside the reach of the actor', async () => {
    prisma.materialOrder.findMany.mockResolvedValue([{ id: 'o1' }]);
    const actor = buildMaterialsActor(
      'u1',
      { level: 'union', unionId: 2 },
      [3, 4],
    );
    await expect(
      resolveOrderId(prisma as never, lookupScopeFor(actor), 'SOL20260001'),
    ).resolves.toBe('o1');
    expect(prisma.materialOrder.findMany).toHaveBeenCalledWith({
      where: {
        folio_referencia: 'SOL20260001',
        local_field_id: { in: [3, 4] },
      },
      select: { id: true },
      take: 2,
    });
  });

  it('does not filter by field for the unscoped tier', async () => {
    prisma.materialOrder.findMany.mockResolvedValue([{ id: 'o1' }]);
    await resolveOrderId(
      prisma as never,
      lookupScopeFor(buildMaterialsActor('u1', { level: 'all' })),
      'SOL1',
    );
    expect(prisma.materialOrder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { folio_referencia: 'SOL1' } }),
    );
  });

  it('answers 409 MATERIALS_ORDER_FOLIO_AMBIGUOUS when two fields share the folio', async () => {
    prisma.materialOrder.findMany.mockResolvedValue([
      { id: 'o1' },
      { id: 'o2' },
    ]);
    await expect(
      resolveOrderId(
        prisma as never,
        { kind: 'reach', localFieldIds: 'all' },
        'SOL1',
      ),
    ).rejects.toMatchObject({
      response: { code: 'MATERIALS_ORDER_FOLIO_AMBIGUOUS', statusCode: 409 },
    });
  });

  it('club callers only find their own orders', async () => {
    prisma.materialOrder.findMany.mockResolvedValue([{ id: 'o1' }]);
    const club = buildMaterialsActor('owner', { level: 'open' });
    await resolveOrderId(prisma as never, lookupScopeFor(club), 'SOL1');
    expect(prisma.materialOrder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { folio_referencia: 'SOL1', created_by: 'owner' },
      }),
    );
  });

  it('the board of a section also finds its orders', async () => {
    prisma.materialOrder.findMany.mockResolvedValue([{ id: 'o1' }]);
    const board = buildMaterialsActor('owner', { level: 'open' }, [], 5);
    await resolveOrderId(prisma as never, lookupScopeFor(board), 'SOL1');
    expect(prisma.materialOrder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          folio_referencia: 'SOL1',
          OR: [{ created_by: 'owner' }, { club_section_id: 5 }],
        },
      }),
    );
  });

  it('answers 404 order_not_found outside the reach (no hit)', async () => {
    prisma.materialOrder.findMany.mockResolvedValue([]);
    await expect(
      resolveOrderId(
        prisma as never,
        { kind: 'reach', localFieldIds: [1] },
        'SOL9',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
