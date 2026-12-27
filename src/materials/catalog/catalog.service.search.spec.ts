import { CatalogService } from './catalog.service';

describe('CatalogService.list search', () => {
  const prisma = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'p-1' }]),
    materialProduct: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
  };
  const service = new CatalogService(prisma as never);

  beforeEach(() => jest.clearAllMocks());

  it('matches the title ignoring accents, with LIKE wildcards literal', async () => {
    await service.list({ q: 'pañoleta cap%_x' }, false, undefined);

    const [sql] = prisma.$queryRaw.mock.calls[0];
    expect(sql.values).toEqual(
      expect.arrayContaining(['%panoleta%', '%cap\\%\\_x%']),
    );
    const { where } = prisma.materialProduct.findMany.mock.calls[0][0];
    expect(where.id).toEqual({ in: ['p-1'] });
  });
});
