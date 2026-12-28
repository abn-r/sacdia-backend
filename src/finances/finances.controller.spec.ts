import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { FinancesController } from './finances.controller';
import { FinanceListQueryDto } from './dto';
import { AUTHORIZATION_RESOURCE_KEY } from '../common/decorators/authorization-resource.decorator';
import { PERMISSIONS_KEY } from '../common/decorators/permissions.decorator';

describe('FinancesController (reports routes)', () => {
  const financesService = {
    remove: jest.fn(),
    getSummary: jest.fn(),
    findByClub: jest.fn(),
    getPostClosingChanges: jest.fn(),
  };
  const reports = {
    getOverview: jest.fn(),
    getByCategory: jest.fn(),
    getMonthlySeries: jest.fn(),
    buildExport: jest.fn(),
  };
  let controller: FinancesController;

  beforeEach(() => {
    jest.resetAllMocks();
    controller = new FinancesController(financesService as any, reports as any);
  });

  const reqWithSection = (sectionId?: number) => ({
    user: { sub: 'user-1' },
    authorization: {
      effective: {
        scope: {
          club: sectionId ? { section: { club_section_id: sectionId } } : null,
        },
      },
    },
  });

  it('overview passes the caller id and the query', async () => {
    reports.getOverview.mockResolvedValue({ data: [] });

    await controller.getOverview({ year: 2026 }, reqWithSection());

    expect(reports.getOverview).toHaveBeenCalledWith('user-1', { year: 2026 });
  });

  it('export writes the xlsx headers and ends the response with the buffer', async () => {
    const buffer = Buffer.from('xlsx');
    reports.buildExport.mockResolvedValue({
      buffer,
      contentType: 'application/vnd.test',
      contentDisposition: 'attachment; filename="finanzas-a-2026.xlsx"',
    });
    const res = { set: jest.fn(), end: jest.fn() };

    await controller.exportMovements(
      1,
      { year: 2026 },
      res as any,
      reqWithSection(7),
    );

    expect(reports.buildExport).toHaveBeenCalledWith(1, { year: 2026 }, 7, {
      userId: 'user-1',
      authorization: expect.any(Object),
    });
    expect(res.set).toHaveBeenCalledWith({
      'Content-Type': 'application/vnd.test',
      'Content-Disposition': 'attachment; filename="finanzas-a-2026.xlsx"',
      'Content-Length': buffer.length,
    });
    expect(res.end).toHaveBeenCalledWith(buffer);
  });

  it('export sets Cache-Control only when the file asks for it (pdf)', async () => {
    const buffer = Buffer.from('%PDF');
    reports.buildExport.mockResolvedValue({
      buffer,
      contentType: 'application/pdf',
      contentDisposition: 'attachment; filename="finanzas-a-2026.pdf"',
      cacheControl: 'no-store',
    });
    const res = { set: jest.fn(), end: jest.fn() };

    await controller.exportMovements(
      1,
      { year: 2026, format: 'pdf' },
      res as any,
      reqWithSection(7),
    );

    expect(reports.buildExport).toHaveBeenCalledWith(
      1,
      { year: 2026, format: 'pdf' },
      7,
      { userId: 'user-1', authorization: expect.any(Object) },
    );
    expect(res.set).toHaveBeenCalledWith({
      'Content-Type': 'application/pdf',
      'Content-Disposition': 'attachment; filename="finanzas-a-2026.pdf"',
      'Content-Length': buffer.length,
      'Cache-Control': 'no-store',
    });
  });

  it('by-category and summary scope a section member to their section', async () => {
    reports.getByCategory.mockResolvedValue({});
    financesService.getSummary.mockResolvedValue({});

    await controller.getByCategory(1, { year: 2026 }, reqWithSection(7));
    await controller.getSummary(1, 2026, 3, 9, reqWithSection(7));

    expect(reports.getByCategory).toHaveBeenCalledWith(1, { year: 2026 }, 7);
    expect(financesService.getSummary).toHaveBeenCalledWith(
      1,
      2026,
      3,
      7,
      9,
      'user-1',
    );
  });

  it('monthly scopes a section member to their section', async () => {
    reports.getMonthlySeries.mockResolvedValue({ items: [] });

    await controller.getMonthly(
      1,
      { from: '2026-01', to: '2026-03' },
      reqWithSection(7),
    );
    await controller.getMonthly(1, {}, reqWithSection());

    expect(reports.getMonthlySeries).toHaveBeenNthCalledWith(
      1,
      1,
      { from: '2026-01', to: '2026-03' },
      7,
    );
    expect(reports.getMonthlySeries).toHaveBeenNthCalledWith(2, 1, {}, null);
  });

  it('remove takes the reason from the body first, then from ?reason=', async () => {
    await controller.remove(
      5,
      { user: { sub: 'u' } },
      { reason: 'del body' },
      'del query',
    );
    await controller.remove(5, { user: { sub: 'u' } }, undefined, 'del query');

    expect(financesService.remove).toHaveBeenNthCalledWith(
      1,
      5,
      'u',
      'del body',
    );
    expect(financesService.remove).toHaveBeenNthCalledWith(
      2,
      5,
      'u',
      'del query',
    );
  });

  it('declares the overview route before the :financeId route so it is not swallowed', () => {
    const proto = FinancesController.prototype;
    const names = Object.getOwnPropertyNames(proto);
    expect(names.indexOf('getOverview')).toBeLessThan(names.indexOf('findOne'));
  });

  describe('GET /clubs/:clubId/finances query', () => {
    const errorsFor = async (plain: Record<string, unknown>) =>
      validate(plainToInstance(FinanceListQueryDto, plain), {
        whitelist: true,
        forbidNonWhitelisted: true,
      });

    it('accepts what the app sends (year, month as strings)', async () => {
      const plain = { year: '2026', month: '4' };
      expect(await errorsFor(plain)).toHaveLength(0);
      const dto = plainToInstance(FinanceListQueryDto, plain);
      expect(dto).toMatchObject({ year: 2026, month: 4 });
    });

    it('accepts every parameter the panel sends, converted to numbers', async () => {
      const plain = {
        year: '2026',
        month: '4',
        clubTypeId: '2',
        club_section_id: '9',
        categoryId: '3',
        page: '2',
        limit: '100',
      };
      expect(await errorsFor(plain)).toHaveLength(0);
      expect(plainToInstance(FinanceListQueryDto, plain)).toMatchObject({
        year: 2026,
        month: 4,
        clubTypeId: 2,
        club_section_id: 9,
        categoryId: 3,
        page: 2,
        limit: 100,
      });
    });

    it('keeps tolerating page=0 and limit>100 as before (capped in the controller)', async () => {
      expect(await errorsFor({ page: '0', limit: '500' })).toHaveLength(0);
    });

    it('accepts the new filters and rejects bad values', async () => {
      expect(
        await errorsFor({
          type: 'income',
          search: 'x',
          post_closing: 'deleted',
        }),
      ).toHaveLength(0);
      expect(
        (await errorsFor({ type: 'other' })).map((e) => e.property),
      ).toEqual(['type']);
      expect(
        (await errorsFor({ post_closing: 'all' })).map((e) => e.property),
      ).toEqual(['post_closing']);
      expect(
        (await errorsFor({ search: 'a'.repeat(201) })).map((e) => e.property),
      ).toEqual(['search']);
      expect((await errorsFor({ year: 'abc' })).map((e) => e.property)).toEqual(
        ['year'],
      );
    });

    it('maps the query names onto the service filters and the caller', async () => {
      financesService.findByClub.mockResolvedValue({ data: [] });

      await controller.findByClub(
        1,
        {
          year: 2026,
          month: 4,
          clubTypeId: 2,
          categoryId: 3,
          club_section_id: 9,
          page: 2,
          limit: 500,
          type: 'expense',
          search: 'luz',
          post_closing: 'changed',
        },
        reqWithSection(7),
      );

      const [clubId, filters, pagination, userSectionId, viewerId] =
        financesService.findByClub.mock.calls[0];
      expect(clubId).toBe(1);
      expect(filters).toEqual({
        year: 2026,
        month: 4,
        clubTypeId: 2,
        categoryId: 3,
        clubSectionId: 9,
        type: 'expense',
        search: 'luz',
        postClosing: 'changed',
      });
      expect(pagination).toMatchObject({ page: 2, limit: 100 });
      expect(userSectionId).toBe(7);
      expect(viewerId).toBe('user-1');
    });
  });

  it.each(['short', 'medium', 'long'])(
    'limits the export to 12 a minute per user (%s tier)',
    (tier) => {
      const handler = FinancesController.prototype.exportMovements;
      expect(Reflect.getMetadata(`THROTTLER:LIMIT${tier}`, handler)).toBe(12);
      expect(Reflect.getMetadata(`THROTTLER:TTL${tier}`, handler)).toBe(60_000);
    },
  );

  describe('GET /finances/:financeId/post-closing-changes', () => {
    const handler = FinancesController.prototype.getPostClosingChanges;

    it('requires finances:read on the finance resource', () => {
      expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toEqual({
        permissions: ['finances:read'],
        mode: 'all',
      });
      expect(Reflect.getMetadata(AUTHORIZATION_RESOURCE_KEY, handler)).toEqual({
        type: 'finance',
        idParam: 'financeId',
      });
    });

    it('delegates to the service', async () => {
      financesService.getPostClosingChanges.mockResolvedValue({ data: [] });

      await expect(controller.getPostClosingChanges(5)).resolves.toEqual({
        data: [],
      });
      expect(financesService.getPostClosingChanges).toHaveBeenCalledWith(5);
    });
  });
});
