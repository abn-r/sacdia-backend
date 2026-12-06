import 'reflect-metadata';
import { PATH_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { MonthlyReportsService } from './monthly-reports.service';
import { ClubMonthlyReportsController } from './club-monthly-reports.controller';
import { AUTHORIZATION_RESOURCE_KEY } from '../common/decorators/authorization-resource.decorator';
import { PERMISSIONS_KEY } from '../common/decorators/permissions.decorator';
import { ErrorCode } from '../common/errors/error-codes';

const REPORT_ID = '11111111-1111-4111-8111-111111111111';
const PDF = Buffer.from('%PDF-club-monthly');

describe('MonthlyReportsService club routes', () => {
  const prisma = {
    clubs: { findUnique: jest.fn() },
    club_sections: { findMany: jest.fn() },
    monthly_reports: { findMany: jest.fn(), findFirst: jest.fn() },
  };
  const authorizationContext = { resolveUserAuthorization: jest.fn() };
  let service: MonthlyReportsService;

  beforeEach(() => {
    jest.resetAllMocks();
    service = new MonthlyReportsService(
      prisma as any,
      authorizationContext as any,
    );
  });

  describe('listForClub', () => {
    it('404 CLUB_NOT_FOUND when the club does not exist', async () => {
      prisma.clubs.findUnique.mockResolvedValue(null);
      await expect(service.listForClub(9)).rejects.toMatchObject({
        code: ErrorCode.CLUB_NOT_FOUND,
      });
      expect(prisma.monthly_reports.findMany).not.toHaveBeenCalled();
    });

    it('returns sections and flat reports without snapshot', async () => {
      prisma.clubs.findUnique.mockResolvedValue({ club_id: 5 });
      prisma.club_sections.findMany.mockResolvedValue([
        {
          club_section_id: 11,
          active: true,
          created_at: new Date('2026-01-02T03:04:05.000Z'),
        },
      ]);
      const generated = new Date('2026-03-01T00:00:00.000Z');
      prisma.monthly_reports.findMany.mockResolvedValue([
        {
          monthly_report_id: REPORT_ID,
          month: 3,
          year: 2026,
          status: 'generated',
          generated_at: generated,
          submitted_at: null,
          club_enrollment: { club_section_id: 11 },
          manual_data: { manual_data_id: 'manual-1' },
        },
        {
          monthly_report_id: 'report-blank',
          month: 2,
          year: 2026,
          status: 'submitted',
          generated_at: generated,
          submitted_at: generated,
          club_enrollment: { club_section_id: 11 },
          manual_data: null,
        },
      ]);

      const result = await service.listForClub(5);

      expect(result).toEqual({
        sections: [
          {
            club_section_id: 11,
            active: true,
            created_at: '2026-01-02T03:04:05.000Z',
          },
        ],
        reports: [
          {
            monthly_report_id: REPORT_ID,
            club_section_id: 11,
            month: 3,
            year: 2026,
            status: 'generated',
            generated_at: generated,
            submitted_at: null,
            has_club_data: true,
          },
          {
            monthly_report_id: 'report-blank',
            club_section_id: 11,
            month: 2,
            year: 2026,
            status: 'submitted',
            generated_at: generated,
            submitted_at: generated,
            has_club_data: false,
          },
        ],
      });
      const args = prisma.monthly_reports.findMany.mock.calls[0][0];
      expect(args.where).toEqual({
        club_enrollment: { club_section: { main_club_id: 5 } },
      });
      expect(args.select.snapshot_data).toBeUndefined();
      expect(args.orderBy).toEqual([{ year: 'desc' }, { month: 'desc' }]);
      expect(prisma.club_sections.findMany.mock.calls[0][0].where).toEqual({
        main_club_id: 5,
      });
    });
  });

  describe('assertReportBelongsToClub', () => {
    it('404 MONTHLY_REPORT_NOT_FOUND when the report is outside the club', async () => {
      prisma.monthly_reports.findFirst.mockResolvedValue(null);
      await expect(
        service.assertReportBelongsToClub(5, REPORT_ID),
      ).rejects.toMatchObject({ code: ErrorCode.MONTHLY_REPORT_NOT_FOUND });
      expect(prisma.monthly_reports.findFirst.mock.calls[0][0].where).toEqual({
        monthly_report_id: REPORT_ID,
        club_enrollment: { club_section: { main_club_id: 5 } },
      });
    });

    it('resolves when the report belongs to the club', async () => {
      prisma.monthly_reports.findFirst.mockResolvedValue({
        monthly_report_id: REPORT_ID,
      });
      await expect(
        service.assertReportBelongsToClub(5, REPORT_ID),
      ).resolves.toBeUndefined();
    });
  });
});

describe('ClubMonthlyReportsController', () => {
  let reports: Record<string, jest.Mock>;
  let artifacts: Record<string, jest.Mock>;
  let controller: ClubMonthlyReportsController;

  beforeEach(() => {
    reports = {
      assertPeriodicReportsAccess: jest.fn().mockResolvedValue(undefined),
      assertReportBelongsToClub: jest.fn().mockResolvedValue(undefined),
      listForClub: jest.fn().mockResolvedValue({ sections: [], reports: [] }),
    };
    artifacts = {
      getStoredPdfBuffer: jest.fn().mockResolvedValue(PDF),
      resolveDownloadFilename: jest.fn().mockResolvedValue('informe.pdf'),
    };
    controller = new ClubMonthlyReportsController(
      reports as any,
      artifacts as any,
    );
  });

  const req = { user: { sub: 'actor' } };

  it('list: checks access then wraps the data', async () => {
    await expect(controller.listForClub(5, req)).resolves.toEqual({
      status: 'success',
      data: { sections: [], reports: [] },
    });
    expect(reports.assertPeriodicReportsAccess).toHaveBeenCalledWith('actor');
    expect(reports.listForClub).toHaveBeenCalledWith(5);
  });

  it('list: coordinator refusal short-circuits the query', async () => {
    reports.assertPeriodicReportsAccess.mockRejectedValue(new Error('403'));
    await expect(controller.listForClub(5, req)).rejects.toThrow('403');
    expect(reports.listForClub).not.toHaveBeenCalled();
  });

  it('pdf: streams the stored artifact after the club check', async () => {
    const res = { set: jest.fn(), end: jest.fn() };
    await controller.downloadPdf(5, REPORT_ID, req, res as any);
    expect(reports.assertReportBelongsToClub).toHaveBeenCalledWith(
      5,
      REPORT_ID,
    );
    expect(artifacts.getStoredPdfBuffer).toHaveBeenCalledWith(REPORT_ID);
    expect(res.end).toHaveBeenCalledWith(PDF);
  });

  it('pdf: a report outside the club never reaches the artifact', async () => {
    reports.assertReportBelongsToClub.mockRejectedValue(new Error('404'));
    const res = { set: jest.fn(), end: jest.fn() };
    await expect(
      controller.downloadPdf(5, REPORT_ID, req, res as any),
    ).rejects.toThrow('404');
    expect(artifacts.getStoredPdfBuffer).not.toHaveBeenCalled();
  });

  it.each([
    ['listForClub', 'clubs/:clubId/monthly-reports', 'reports:read'],
    [
      'downloadPdf',
      'clubs/:clubId/monthly-reports/:reportId/pdf',
      'reports:download',
    ],
  ])('%s metadata', (name, path, permission) => {
    const handler = (ClubMonthlyReportsController.prototype as any)[name];
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBeDefined();
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toEqual({
      mode: 'all',
      permissions: [permission],
    });
    expect(Reflect.getMetadata(AUTHORIZATION_RESOURCE_KEY, handler)).toEqual({
      type: 'club',
      clubIdParam: 'clubId',
      pastorDistrict: true,
    });
  });
});
