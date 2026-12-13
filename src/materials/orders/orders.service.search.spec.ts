import { OrdersService } from './orders.service';
import { buildMaterialsActor } from '../shared/materials-actor';

describe('OrdersService.list search escaping', () => {
  const prisma = {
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

  it('escapes LIKE wildcards in q for folio, creator names and club name', async () => {
    await service.list(
      { q: 'SOL%_1' },
      buildMaterialsActor('u1', { level: 'all' }),
    );

    const { where } = prisma.materialOrder.findMany.mock.calls[0][0];
    const escaped = 'SOL\\%\\_1';
    expect(where.AND).toContainEqual({
      OR: [
        { folio_referencia: { contains: escaped, mode: 'insensitive' } },
        { creator: { name: { contains: escaped, mode: 'insensitive' } } },
        {
          creator: {
            paternal_last_name: { contains: escaped, mode: 'insensitive' },
          },
        },
        {
          club_section: {
            clubs: { name: { contains: escaped, mode: 'insensitive' } },
          },
        },
      ],
    });
  });
});
