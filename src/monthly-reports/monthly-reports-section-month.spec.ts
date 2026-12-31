jest.mock('../reports/report-visibility-scope', () => {
  const actual = jest.requireActual('../reports/report-visibility-scope');
  return { ...actual, resolveReportVisibilityScopeForActor: jest.fn() };
});

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ErrorCode } from '../common/errors/error-codes';
import { AUTHORIZATION_RESOURCE_KEY } from '../common/decorators/authorization-resource.decorator';
import { PERMISSIONS_KEY } from '../common/decorators/permissions.decorator';
import { resolveReportVisibilityScopeForActor } from '../reports/report-visibility-scope';
import { ListMonthlyReportsAdminQueryDto } from './dto';
import {
  MONTHLY_REPORT_AUDIT_ENTITY,
  MONTHLY_REPORT_DELIVERED_LATE,
} from './monthly-report-audit';
import { MonthlyReportsController } from './monthly-reports.controller';
import { MonthlyReportsService } from './monthly-reports.service';

const resolveBase = resolveReportVisibilityScopeForActor as jest.Mock;

const YEAR = {
  year_id: 1,
  start_date: new Date('2026-01-01T00:00:00.000Z'),
  end_date: new Date('2026-12-31T00:00:00.000Z'),
  active: true,
};

const SECTION = {
  club_section_id: 44,
  club_type_id: 2,
  created_at: new Date('2025-01-01T00:00:00Z'),
  club_types: { club_type_id: 2, name: 'Conquistadores' },
  clubs: {
    club_id: 100,
    name: 'Club Orión',
    local_field_id: 7,
    local_fields: {
      local_field_id: 7,
      name: 'Campo Valle',
      union_id: 20,
      unions: {
        union_id: 20,
        name: 'Unión Norte',
        division_id: 1,
        divisions: { division_id: 1, name: 'Interamericana' },
      },
    },
  },
};

describe('MonthlyReportsService late delivery', () => {
  const prisma = {
    club_sections: {
      count: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
    },
    ecclesiastical_years: { findFirst: jest.fn() },
    club_enrollments: { findMany: jest.fn() },
    system_config: { findUnique: jest.fn() },
    monthly_reports: { updateMany: jest.fn() },
  };
  const authorizationContext = {
    resolveUserAuthorization: jest.fn().mockResolvedValue({}),
  };
  const auditLogs = { recordEvent: jest.fn() };
  const service = new MonthlyReportsService(
    prisma as any,
    authorizationContext as any,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    auditLogs as any,
  );
  const NOW = new Date('2026-12-14T18:00:00Z');

  const withReport = (report: unknown) =>
    prisma.club_enrollments.findMany.mockResolvedValue([
      {
        club_enrollment_id: 'e-44',
        status: 'active',
        monthly_reports: report ? [report] : [],
      },
    ]);

  beforeEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
    resolveBase.mockResolvedValue({ access: 'local_field', localFieldId: 7 });
    prisma.club_sections.count.mockResolvedValue(1);
    prisma.club_sections.findFirst.mockResolvedValue(SECTION);
    prisma.club_sections.findMany.mockResolvedValue([]);
    prisma.ecclesiastical_years.findFirst.mockResolvedValue(YEAR);
    prisma.system_config.findUnique.mockResolvedValue(null);
    prisma.monthly_reports.updateMany.mockResolvedValue({ count: 1 });
    withReport(null);
  });

  it.each([
    ['a coordinator', { access: 'club_sections', clubSectionIds: [44] }],
    ['a club role', { access: 'club_section', clubSectionId: 44 }],
  ])('%s cannot deliver on behalf of the club', async (_, scope) => {
    resolveBase.mockResolvedValue(scope);

    await expect(
      service.deliverLate('u', 44, 2026, 11, NOW),
    ).rejects.toMatchObject({ code: ErrorCode.GUARD_PERMISSION_DENIED });
  });

  it('a section outside the territory is 403 REPORTS_SCOPE_FORBIDDEN', async () => {
    prisma.club_sections.count.mockResolvedValue(0);

    await expect(
      service.deliverLate('u', 44, 2026, 11, NOW),
    ).rejects.toMatchObject({ code: ErrorCode.REPORTS_SCOPE_FORBIDDEN });
  });

  it('before the cut is 400 MONTHLY_REPORT_PERIOD_OPEN', async () => {
    await expect(
      service.deliverLate('u', 44, 2026, 12, NOW),
    ).rejects.toMatchObject({ code: ErrorCode.MONTHLY_REPORT_PERIOD_OPEN });
  });

  it('a delivered month is 409 MONTHLY_REPORT_ALREADY_DELIVERED', async () => {
    withReport({
      monthly_report_id: 'r-1',
      status: 'submitted',
      submitted_at: new Date(),
      delivered_via: 'cut',
      manual_data: null,
    });

    await expect(
      service.deliverLate('u', 44, 2026, 11, NOW),
    ).rejects.toMatchObject({
      code: ErrorCode.MONTHLY_REPORT_ALREADY_DELIVERED,
    });
  });

  it('a month of a closed year is 409 MONTHLY_REPORT_YEAR_CLOSED', async () => {
    prisma.ecclesiastical_years.findFirst.mockResolvedValue({
      ...YEAR,
      active: false,
    });

    await expect(
      service.deliverLate('u', 44, 2026, 11, new Date('2027-01-10T18:00:00Z')),
    ).rejects.toMatchObject({ code: ErrorCode.MONTHLY_REPORT_YEAR_CLOSED });
  });

  it('creates, generates and delivers the month as manual, and audits it', async () => {
    const draft = jest
      .spyOn(service, 'getOrCreateDraft')
      .mockResolvedValue({ monthly_report_id: 'r-9', status: 'draft' } as any);
    const generate = jest
      .spyOn(service, 'generate')
      .mockResolvedValue({} as any);
    jest
      .spyOn(service, 'getSectionMonth')
      .mockResolvedValue({ row: { state: 'empty' } } as any);

    const row = await service.deliverLate('actor', 44, 2026, 11, NOW);

    expect(draft).toHaveBeenCalledWith('e-44', 11, 2026);
    expect(generate).toHaveBeenCalledWith('r-9', 'actor');
    expect(prisma.monthly_reports.updateMany).toHaveBeenCalledWith({
      where: { monthly_report_id: 'r-9', status: 'generated' },
      data: {
        status: 'submitted',
        submitted_at: NOW,
        submitted_by: 'actor',
        delivered_via: 'manual',
      },
    });
    expect(auditLogs.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        entity_type: MONTHLY_REPORT_AUDIT_ENTITY,
        entity_id: 'r-9',
        action: MONTHLY_REPORT_DELIVERED_LATE,
        actor_user_id: 'actor',
      }),
    );
    expect(row).toEqual({ state: 'empty' });
  });
});

describe('MonthlyReportsService section month detail', () => {
  it('returns the frozen snapshot without the enrollment address or fees', async () => {
    const prisma = {
      club_sections: {
        findFirst: jest.fn().mockResolvedValue(SECTION),
        findMany: jest.fn().mockResolvedValue([
          {
            club_section_id: 45,
            club_types: { club_type_id: 1, name: 'Aventureros' },
          },
        ]),
      },
      ecclesiastical_years: { findFirst: jest.fn().mockResolvedValue(YEAR) },
      system_config: { findUnique: jest.fn().mockResolvedValue(null) },
      club_enrollments: {
        findMany: jest.fn().mockResolvedValue([
          {
            club_enrollment_id: 'e-44',
            status: 'active',
            monthly_reports: [
              {
                monthly_report_id: 'r-1',
                status: 'submitted',
                submitted_at: new Date('2026-12-05T23:00:00Z'),
                delivered_via: 'cut',
                snapshot_data: {
                  member_count: 18,
                  meeting_days: ['sábado'],
                  activities: {
                    total: 1,
                    list: [
                      { name: 'Caminata', type: 1, date: '2026-11-07', lat: 1 },
                    ],
                  },
                  honors: { started: 1, completed: 0, details: [] },
                  directiva: [{ name: 'Mateo Herrera', role: 'director' }],
                  address: 'Calle 1',
                },
                manual_data: null,
              },
            ],
          },
        ]),
      },
    };
    const service = new MonthlyReportsService(prisma as any, {} as any);

    const data = await service.getSectionMonth(
      44,
      2026,
      11,
      new Date('2026-12-14T18:00:00Z'),
    );

    expect(data.row).toEqual(
      expect.objectContaining({
        club_section_id: 44,
        state: 'empty',
        delivered_via: 'cut',
        member_count: 18,
        activities_count: 1,
      }),
    );
    expect(data.section.siblings).toEqual([
      {
        club_section_id: 45,
        club_type: { club_type_id: 1, name: 'Aventureros' },
      },
    ]);
    expect(data.system).toEqual(
      expect.objectContaining({
        source: 'snapshot',
        activities: [{ name: 'Caminata', type: 1, date: '2026-11-07' }],
      }),
    );
    expect(JSON.stringify(data)).not.toContain('Calle 1');
    expect(data.club_data).toBeNull();
  });
});

describe('Monthly report section routes', () => {
  const proto = MonthlyReportsController.prototype as any;

  it('the detail reads with reports:read inside the section scope, coordinators included', () => {
    expect(
      Reflect.getMetadata(PERMISSIONS_KEY, proto.getSectionMonth).permissions,
    ).toEqual(['reports:read']);
    expect(
      Reflect.getMetadata(AUTHORIZATION_RESOURCE_KEY, proto.getSectionMonth),
    ).toEqual({
      type: 'club_section',
      idParam: 'sectionId',
      coordinatorSections: true,
    });
  });

  it('late delivery needs reports:update and never lets coordinators through the guard', () => {
    expect(
      Reflect.getMetadata(PERMISSIONS_KEY, proto.deliverLate).permissions,
    ).toEqual(['reports:update']);
    expect(
      Reflect.getMetadata(AUTHORIZATION_RESOURCE_KEY, proto.deliverLate),
    ).toEqual({ type: 'club_section', idParam: 'sectionId' });
  });
});

describe('ListMonthlyReportsAdminQueryDto', () => {
  const errors = async (query: Record<string, unknown>) =>
    (
      await validate(plainToInstance(ListMonthlyReportsAdminQueryDto, query))
    ).map((error) => error.property);

  it('accepts the documented filters', async () => {
    await expect(
      errors({
        club_type_id: '2',
        local_field_id: '7',
        year: '2026',
        month: '11',
        status: 'submitted',
        page: '1',
        limit: '100',
      }),
    ).resolves.toEqual([]);
  });

  it.each([
    [{ status: 'approved' }, 'status'],
    [{ month: '13' }, 'month'],
    [{ year: '1999' }, 'year'],
    [{ limit: '101' }, 'limit'],
    [{ page: '0' }, 'page'],
  ])('rejects %j', async (query, property) => {
    await expect(errors(query)).resolves.toEqual([property]);
  });
});
