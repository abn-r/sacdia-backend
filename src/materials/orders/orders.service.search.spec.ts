import { OrdersService } from './orders.service';
import { buildMaterialsActor } from '../shared/materials-actor';

describe('OrdersService.list search', () => {
  const prisma = {
    $queryRaw: jest.fn(),
    materialOrder: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
  };
  const service = new OrdersService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
  );

  beforeEach(() => jest.clearAllMocks());

  it('matches creator and club names ignoring accents, folio literally', async () => {
    prisma.$queryRaw
      .mockResolvedValueOnce([{ id: 'u-9' }])
      .mockResolvedValueOnce([{ id: 4 }]);

    await service.list(
      { q: 'Orión%' },
      buildMaterialsActor('u1', { level: 'all' }),
    );

    const [sql] = prisma.$queryRaw.mock.calls[0];
    expect(sql.values).toContain('%Orion\\%%');
    const { where } = prisma.materialOrder.findMany.mock.calls[0][0];
    expect(where.AND).toContainEqual({
      OR: [
        { folio_referencia: { contains: 'Orión\\%', mode: 'insensitive' } },
        { created_by: { in: ['u-9'] } },
        { club_section: { main_club_id: { in: [4] } } },
      ],
    });
  });
});
