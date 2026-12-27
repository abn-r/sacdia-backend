jest.mock('./report-visibility-scope', () => ({
  resolveReportVisibilityScopeForActor: jest.fn(),
}));
jest.mock('../common/authorization/periodic-reports-access', () => ({
  isCoordinatorOnlyForPeriodicReports: jest.fn(),
  clubRoleReportSectionLimit: jest.fn(),
}));

import { ErrorCode } from '../common/errors/error-codes';
import { AUTHORIZATION_RESOURCE_KEY } from '../common/decorators/authorization-resource.decorator';
import { PERMISSIONS_KEY } from '../common/decorators/permissions.decorator';
import { ReportsDeliveryController } from './reports-delivery.controller';
import {
  clubRoleReportSectionLimit,
  isCoordinatorOnlyForPeriodicReports,
} from '../common/authorization/periodic-reports-access';
import { resolveReportVisibilityScopeForActor } from './report-visibility-scope';
import {
  GENERATE_MISSING_MAX_SECTIONS,
  ReportsDeliveryService,
} from './reports-delivery.service';

const resolveBase = resolveReportVisibilityScopeForActor as jest.Mock;
const coordinatorOnly = isCoordinatorOnlyForPeriodicReports as jest.Mock;
const sectionLimit = clubRoleReportSectionLimit as jest.Mock;

const DIVISION = { division_id: 1, name: 'Interamericana' };
const UNION = { union_id: 20, name: 'Unión Norte', divisions: DIVISION };
const FIELD = { local_field_id: 7, name: 'Campo Valle', unions: UNION };

const YEAR = {
  year_id: 1,
  start_date: new Date('2026-01-01T00:00:00.000Z'),
  end_date: new Date('2026-12-31T00:00:00.000Z'),
  active: true,
};

function section(
  id: number,
  club: { id: number; name: string },
  type = 'Conquistadores',
) {
  const typeId = type === 'Conquistadores' ? 2 : 1;
  return {
    club_section_id: id,
    club_type_id: typeId,
    created_at: new Date('2025-01-01T00:00:00Z'),
    active: true,
    club_types: { club_type_id: typeId, name: type },
    clubs: {
      club_id: club.id,
      name: club.name,
      local_field_id: 7,
      local_fields: {
        local_field_id: 7,
        name: 'Campo Valle',
        union_id: 20,
        unions: {
          union_id: 20,
          name: 'Unión Norte',
          division_id: 1,
          divisions: DIVISION,
        },
      },
    },
  };
}

const ORION = { id: 100, name: 'Club Orión' };
const ALBA = { id: 101, name: 'Club Alba' };

const enrollment = (
  sec: ReturnType<typeof section>,
  report: {
    status: string;
    withData: boolean;
    via?: string;
  } | null,
  status = 'active',
) => ({
  club_enrollment_id: `e-${sec.club_section_id}`,
  status,
  club_section: sec,
  monthly_reports: report
    ? [
        {
          monthly_report_id: `r-${sec.club_section_id}`,
          status: report.status,
          submitted_at:
            report.status === 'submitted'
              ? new Date('2026-12-05T23:00:00Z')
              : null,
          delivered_via: report.via ?? null,
          manual_data: report.withData ? { manual_data_id: 'm' } : null,
        },
      ]
    : [],
});

describe('ReportsDeliveryService', () => {
  const prisma = {
    ecclesiastical_years: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
    },
    system_config: { findUnique: jest.fn() },
    club_sections: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      count: jest.fn(),
    },
    club_enrollments: { findMany: jest.fn() },
    monthly_reports: { findMany: jest.fn() },
    quarterly_reports: { findMany: jest.fn(), findUnique: jest.fn() },
    annual_reports: { findMany: jest.fn(), findUnique: jest.fn() },
    divisions: { findUnique: jest.fn() },
    unions: { findUnique: jest.fn() },
    local_fields: { findUnique: jest.fn() },
    clubs: { findUnique: jest.fn() },
  };
  const authorizationContext = {
    resolveUserAuthorization: jest.fn().mockResolvedValue({}),
  };
  const coordination = { getEffectiveCoordinatorSectionIds: jest.fn() };
  const periodicData = { getFreezeGraceDays: jest.fn() };
  const quarterlyReports = {
    generateOnDemand: jest.fn(),
    computedDataForPdf: jest.fn(),
  };
  const annualReports = {
    generateOnDemand: jest.fn(),
    computedDataForPdf: jest.fn(),
  };

  const service = new ReportsDeliveryService(
    prisma as any,
    authorizationContext as any,
    coordination as any,
    periodicData as any,
    quarterlyReports as any,
    annualReports as any,
  );

  const NOW = new Date('2026-12-14T18:00:00Z');
  const ALL_SECTIONS = [
    section(1, ORION),
    section(2, ORION, 'Aventureros'),
    section(3, ALBA),
    section(4, ALBA, 'Aventureros'),
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    coordinatorOnly.mockReturnValue(false);
    sectionLimit.mockReturnValue(undefined);
    prisma.ecclesiastical_years.findMany.mockResolvedValue([YEAR]);
    prisma.clubs.findUnique.mockResolvedValue({ club_id: ORION.id });
    resolveBase.mockResolvedValue({ access: 'local_field', localFieldId: 7 });
    prisma.ecclesiastical_years.findFirst.mockResolvedValue(YEAR);
    prisma.ecclesiastical_years.findUnique.mockResolvedValue(YEAR);
    prisma.system_config.findUnique.mockResolvedValue(null);
    prisma.local_fields.findUnique.mockResolvedValue(FIELD);
    prisma.unions.findUnique.mockResolvedValue(UNION);
    prisma.divisions.findUnique.mockResolvedValue(DIVISION);
    prisma.club_sections.findMany.mockResolvedValue(ALL_SECTIONS);
    prisma.club_enrollments.findMany.mockResolvedValue(
      ALL_SECTIONS.map((s) => ({
        club_section_id: s.club_section_id,
        status: 'active',
      })),
    );
    prisma.monthly_reports.findMany.mockResolvedValue([]);
    prisma.quarterly_reports.findMany.mockResolvedValue([]);
    prisma.annual_reports.findMany.mockResolvedValue([]);
    periodicData.getFreezeGraceDays.mockResolvedValue(15);
  });

  describe('monthly summary', () => {
    it('counts each state and the totals equal the sum of the children', async () => {
      prisma.club_enrollments.findMany.mockResolvedValue([
        enrollment(ALL_SECTIONS[0], { status: 'submitted', withData: true }),
        enrollment(ALL_SECTIONS[1], { status: 'submitted', withData: false }),
        enrollment(ALL_SECTIONS[2], null),
        enrollment(ALL_SECTIONS[3], { status: 'draft', withData: true }),
      ]);

      const data = await service.getSummary(
        'u',
        { kind: 'monthly', year: 2026, month: 11 },
        NOW,
      );

      expect(data.totals).toEqual(
        expect.objectContaining({
          expected: 4,
          delivered_with_data: 1,
          delivered_empty: 1,
          late: 2,
        }),
      );
      expect(data.children.map((c) => c.name)).toEqual([
        'Club Alba',
        'Club Orión',
      ]);
      const summed = data.children.reduce(
        (acc, child) => {
          for (const [key, value] of Object.entries(child.counts)) {
            acc[key] = (acc[key] ?? 0) + value;
          }
          return acc;
        },
        {} as Record<string, number>,
      );
      expect(summed).toEqual(data.totals);
    });

    it('a child territory counts the clubs that owe the month, like the header', async () => {
      const BETA = { id: 102, name: 'Club Beta' };
      resolveBase.mockResolvedValue({ access: 'all' });
      prisma.club_sections.findMany.mockResolvedValue([
        ...ALL_SECTIONS,
        section(5, BETA),
      ]);
      prisma.club_enrollments.findMany.mockResolvedValue([
        enrollment(ALL_SECTIONS[0], { status: 'submitted', withData: true }),
        enrollment(ALL_SECTIONS[1], null),
      ]);

      const data = await service.getSummary(
        'u',
        { kind: 'monthly', year: 2026, month: 11 },
        NOW,
      );

      expect(data.scope).toMatchObject({ club_count: 1, section_count: 2 });
      expect(data.children).toEqual([
        expect.objectContaining({
          level: 'division',
          club_count: 1,
          section_count: 2,
        }),
      ]);
    });

    it('a month closed undelivered is not owed: neither expected nor late', async () => {
      prisma.club_enrollments.findMany.mockResolvedValue([
        enrollment(ALL_SECTIONS[0], { status: 'submitted', withData: true }),
        enrollment(
          ALL_SECTIONS[1],
          { status: 'closed_undelivered', withData: false },
          'closed',
        ),
      ]);

      const data = await service.getSummary(
        'u',
        { kind: 'monthly', year: 2026, month: 11 },
        NOW,
      );

      expect(data.totals).toEqual(
        expect.objectContaining({
          expected: 1,
          delivered_with_data: 1,
          late: 0,
          closed_undelivered: 1,
        }),
      );
    });

    it('the report of a section that is not enrolled is listed but adds to no total', async () => {
      prisma.club_enrollments.findMany.mockResolvedValue([
        enrollment(ALL_SECTIONS[0], { status: 'submitted', withData: true }),
        enrollment(
          ALL_SECTIONS[2],
          { status: 'submitted', withData: false },
          'rejected',
        ),
        enrollment(
          ALL_SECTIONS[3],
          { status: 'draft', withData: true },
          'pending_validation',
        ),
      ]);
      const query = { kind: 'monthly' as const, year: 2026, month: 11 };

      const summary = await service.getSummary('u', query, NOW);
      const all = await service.listSections('u', query, NOW);
      const attention = await service.listSections(
        'u',
        { ...query, view: 'attention' },
        NOW,
      );

      expect(summary.totals).toEqual(
        expect.objectContaining({
          expected: 1,
          delivered_with_data: 1,
          delivered_empty: 0,
          late: 0,
        }),
      );
      expect(summary.scope).toEqual(
        expect.objectContaining({ club_count: 1, section_count: 1 }),
      );
      expect(
        all.items.map((item: any) => [
          item.club_section_id,
          item.counts_in_totals,
        ]),
      ).toEqual(
        expect.arrayContaining([
          [1, true],
          [3, false],
          [4, false],
        ]),
      );
      expect(attention.total).toBe(0);
    });

    it('the closing month is due at E + 1 and stays in capture until then', async () => {
      prisma.club_enrollments.findMany.mockResolvedValue([
        enrollment(ALL_SECTIONS[0], null),
      ]);

      const data = await service.getSummary(
        'u',
        { kind: 'monthly', year: 2026, month: 12 },
        NOW,
      );

      expect(data.period).toEqual(
        expect.objectContaining({ cut_at: '2027-01-01T06:00:00.000Z' }),
      );
      expect(data.totals).toEqual(
        expect.objectContaining({ late: 0, not_opened: 1 }),
      );
    });

    it('a scope outside the actor territory is 403 REPORTS_SCOPE_FORBIDDEN', async () => {
      await expect(
        service.getSummary(
          'u',
          { kind: 'monthly', year: 2026, month: 11, scope: 'union:20' },
          NOW,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.REPORTS_SCOPE_FORBIDDEN });
      expect(prisma.club_enrollments.findMany).not.toHaveBeenCalled();
    });

    it('limits a coordinator to the assigned sections', async () => {
      resolveBase.mockResolvedValue({
        access: 'club_sections',
        clubSectionIds: [1, 2],
      });
      prisma.club_enrollments.findMany.mockResolvedValue([]);

      await service.getSummary(
        'coord',
        { kind: 'monthly', year: 2026, month: 11 },
        NOW,
      );

      const where = prisma.club_enrollments.findMany.mock.calls[0][0].where;
      expect(JSON.stringify(where.club_section)).toContain(
        JSON.stringify({ club_section_id: { in: [1, 2] } }),
      );
    });
  });

  describe('sections list', () => {
    it('attention view: delivered empty, not opened, then empty draft; with data is left out', async () => {
      prisma.club_enrollments.findMany.mockResolvedValue([
        enrollment(ALL_SECTIONS[0], null),
        enrollment(ALL_SECTIONS[1], { status: 'draft', withData: false }),
        enrollment(ALL_SECTIONS[2], { status: 'draft', withData: true }),
        enrollment(ALL_SECTIONS[3], { status: 'submitted', withData: false }),
      ]);

      const data = await service.listSections(
        'u',
        { kind: 'monthly', year: 2026, month: 12, view: 'attention' },
        NOW,
      );

      expect(data.items.map((row) => row.club_section_id)).toEqual([4, 1, 2]);
      expect(data.total).toBe(3);
    });

    it('attention view: late months come first', async () => {
      prisma.club_enrollments.findMany.mockResolvedValue([
        enrollment(ALL_SECTIONS[0], { status: 'submitted', withData: false }),
        enrollment(ALL_SECTIONS[1], null),
      ]);

      const data = await service.listSections(
        'u',
        { kind: 'monthly', year: 2026, month: 11, view: 'attention' },
        NOW,
      );

      expect(data.items.map((row) => [row.club_section_id, row.state])).toEqual(
        [
          [2, 'late'],
          [1, 'empty'],
        ],
      );
      expect(data.items[0].days_late).toBe(8);
    });
  });

  describe('quarterly and annual', () => {
    it('a coordinator is 403 PERIODIC_REPORTS_FORBIDDEN', async () => {
      coordinatorOnly.mockReturnValue(true);

      await expect(
        service.getSummary('coord', { kind: 'quarterly', quarter: 4 }, NOW),
      ).rejects.toMatchObject({ code: ErrorCode.PERIODIC_REPORTS_FORBIDDEN });
      await expect(
        service.getPeriodicSection('coord', 1, { kind: 'annual' }, NOW),
      ).rejects.toMatchObject({ code: ErrorCode.PERIODIC_REPORTS_FORBIDDEN });
    });

    it('the detail of a section outside the scope is 403 REPORTS_SCOPE_FORBIDDEN', async () => {
      prisma.club_sections.findFirst.mockResolvedValue({ club_section_id: 9 });
      prisma.club_sections.count.mockResolvedValue(0);

      await expect(
        service.getPeriodicSection(
          'u',
          9,
          { kind: 'quarterly', quarter: 3 },
          NOW,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.REPORTS_SCOPE_FORBIDDEN });
    });

    it('the detail lists top achievers by count and name, without places', async () => {
      prisma.club_sections.findFirst.mockResolvedValue({ club_section_id: 1 });
      prisma.club_sections.count.mockResolvedValue(1);
      prisma.club_sections.findMany.mockResolvedValue([ALL_SECTIONS[0]]);
      prisma.quarterly_reports.findMany.mockResolvedValueOnce([
        {
          club_section_id: 1,
          quarterly_report_id: 50,
          status: 'finalized',
          auto_generated_at: null,
          finalized_at: new Date('2026-10-20T00:00:00Z'),
          recalculated_at: null,
        },
      ]);
      prisma.quarterly_reports.findUnique.mockResolvedValue({
        computed_data: {
          top_achievers: [
            { rank: 2, name: 'Bruno', honors_count: 2 },
            { rank: 1, name: 'Ana', honors_count: 3 },
            { position: 3, name: 'Alma', honors_count: 2 },
          ],
        },
      });

      const data = await service.getPeriodicSection(
        'u',
        1,
        { kind: 'quarterly', quarter: 3 },
        NOW,
      );

      expect(
        (data.report?.computed_data as { top_achievers: unknown[] })
          .top_achievers,
      ).toEqual([
        { name: 'Ana', honors_count: 3 },
        { name: 'Alma', honors_count: 2 },
        { name: 'Bruno', honors_count: 2 },
      ]);
    });

    it('a section without an enrollment of the year owes nothing; a pending one only its reported months', async () => {
      prisma.club_enrollments.findMany.mockResolvedValue([
        { club_section_id: 1, status: 'active' },
        { club_section_id: 2, status: 'pending_validation' },
        { club_section_id: 3, status: 'rejected' },
      ]);
      prisma.monthly_reports.findMany.mockResolvedValue([
        {
          year: 2026,
          month: 10,
          status: 'closed_undelivered',
          submitted_at: null,
          manual_data: null,
          club_enrollment: { club_section_id: 2, status: 'pending_validation' },
        },
      ]);

      const data = await service.getSummary(
        'u',
        { kind: 'quarterly', ecclesiastical_year_id: 1, quarter: 4 },
        NOW,
      );

      expect(data.scope).toMatchObject({ club_count: 1, section_count: 2 });
      expect(data.totals).toEqual(
        expect.objectContaining({ owed: 2, complete: 1, incomplete: 1 }),
      );
      const list = await service.listSections(
        'u',
        { kind: 'quarterly', ecclesiastical_year_id: 1, quarter: 4 },
        NOW,
      );
      const pending = list.items.find((row) => row.club_section_id === 2)!;
      expect(pending.months_total).toBe(1);
      expect(pending.months_late).toEqual([]);
      const active = list.items.find((row) => row.club_section_id === 1)!;
      expect(active.months_late).toEqual([
        { year: 2026, month: 10 },
        { year: 2026, month: 11 },
      ]);
    });

    it('generate missing skips sections without an enrollment of the year', async () => {
      prisma.club_enrollments.findMany.mockResolvedValue([
        { club_section_id: 1, status: 'active' },
        { club_section_id: 2, status: 'closed' },
      ]);
      quarterlyReports.generateOnDemand.mockResolvedValue({});

      const result = await service.generateMissing(
        'u',
        { kind: 'quarterly', ecclesiastical_year_id: 1, quarter: 4 },
        NOW,
      );

      expect(result).toEqual({ created: 2, skipped: 0, failed: 0 });
      expect(
        quarterlyReports.generateOnDemand.mock.calls.map((call) => call[0]),
      ).toEqual([1, 2]);
    });

    it('generate missing creates the reports that do not exist and counts skips and failures', async () => {
      prisma.quarterly_reports.findMany.mockResolvedValue([
        {
          club_section_id: 1,
          quarterly_report_id: 50,
          status: 'draft',
          auto_generated_at: null,
          finalized_at: null,
          recalculated_at: null,
        },
      ]);
      quarterlyReports.generateOnDemand
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce({})
        .mockRejectedValueOnce(new Error('boom'));

      const result = await service.generateMissing(
        'u',
        { kind: 'quarterly', ecclesiastical_year_id: 1, quarter: 3 },
        NOW,
      );

      expect(result).toEqual({ created: 2, skipped: 1, failed: 1 });
      expect(quarterlyReports.generateOnDemand).toHaveBeenCalledWith(2, 1, 3);
    });

    it(`generate missing refuses more than ${GENERATE_MISSING_MAX_SECTIONS} sections`, async () => {
      const many = Array.from(
        { length: GENERATE_MISSING_MAX_SECTIONS + 1 },
        (_, i) => section(i + 1, ORION),
      );
      prisma.club_sections.findMany.mockResolvedValue(many);
      prisma.club_enrollments.findMany.mockResolvedValue(
        many.map((s) => ({
          club_section_id: s.club_section_id,
          status: 'active',
        })),
      );

      await expect(
        service.generateMissing(
          'u',
          { kind: 'annual', ecclesiastical_year_id: 1 },
          NOW,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.REPORTS_GENERATE_TOO_MANY });
      expect(annualReports.generateOnDemand).not.toHaveBeenCalled();
    });

    it('generate missing refuses a period that has not started', async () => {
      await expect(
        service.generateMissing(
          'u',
          { kind: 'quarterly', ecclesiastical_year_id: 1, quarter: 4 },
          new Date('2026-08-01T18:00:00Z'),
        ),
      ).rejects.toMatchObject({ code: ErrorCode.REPORT_PERIOD_IN_FUTURE });
    });
  });

  describe('club delivery', () => {
    // Estella: Conquistadores enrolled, Aventureros with a pending enrollment
    // and only a November report, Guías Mayores without an enrollment.
    const CONQ = section(1, ORION);
    const AVEN = section(2, ORION, 'Aventureros');
    const GUIAS = { ...section(3, ORION), club_type_id: 3 };
    GUIAS.club_types = { club_type_id: 3, name: 'Guías Mayores' };

    beforeEach(() => {
      prisma.club_sections.findMany.mockResolvedValue([CONQ, AVEN, GUIAS]);
      prisma.club_enrollments.findMany.mockResolvedValue([
        { club_section_id: 1, status: 'active' },
        { club_section_id: 2, status: 'pending_validation' },
      ]);
      prisma.monthly_reports.findMany.mockResolvedValue([
        {
          monthly_report_id: 'r-1-10',
          year: 2026,
          month: 10,
          status: 'submitted',
          submitted_at: new Date('2026-11-05T23:00:00Z'),
          manual_data: null,
          club_enrollment: { club_section_id: 1, status: 'active' },
        },
        {
          monthly_report_id: 'r-2-11',
          year: 2026,
          month: 11,
          status: 'draft',
          submitted_at: null,
          manual_data: null,
          club_enrollment: { club_section_id: 2, status: 'pending_validation' },
        },
      ]);
    });

    it('lists only the months each section owes, with the board states', async () => {
      const data = await service.getClubDelivery('u', ORION.id, {}, {}, NOW);

      expect(data.years).toHaveLength(1);
      const [year] = data.years;
      expect(year.ecclesiastical_year.year_id).toBe(1);
      expect(year.sections.map((s) => s.club_section_id)).toEqual([2, 1]);

      const aventureros = year.sections.find((s) => s.club_section_id === 2)!;
      expect(aventureros.months).toEqual([
        expect.objectContaining({
          year: 2026,
          month: 11,
          state: 'late',
          late_reason: 'enrollment_pending',
          monthly_report_id: 'r-2-11',
        }),
      ]);

      const conquistadores = year.sections.find(
        (s) => s.club_section_id === 1,
      )!;
      expect(conquistadores.months).toHaveLength(12);
      const byMonth = new Map(
        conquistadores.months.map((m) => [m.month, m] as const),
      );
      expect(byMonth.get(10)).toMatchObject({
        state: 'empty',
        monthly_report_id: 'r-1-10',
        delivered_at: '2026-11-05T23:00:00.000Z',
      });
      expect(byMonth.get(11)).toMatchObject({ state: 'late', days_late: 8 });
      expect(byMonth.get(12)).toMatchObject({
        state: 'capture',
        capture_kind: 'not_opened',
      });
    });

    it('a pending enrollment owes nothing once its report closed undelivered', async () => {
      prisma.monthly_reports.findMany.mockResolvedValue([
        {
          monthly_report_id: 'r-2-11',
          year: 2026,
          month: 11,
          status: 'closed_undelivered',
          submitted_at: null,
          manual_data: null,
          club_enrollment: { club_section_id: 2, status: 'pending_validation' },
        },
      ]);

      const data = await service.getClubDelivery('u', ORION.id, {}, {}, NOW);
      const aventureros = data.years[0].sections.find(
        (s) => s.club_section_id === 2,
      )!;
      expect(aventureros.months.map((m) => m.state)).toEqual([
        'closed_undelivered',
      ]);
    });

    it('looks only at the club, narrowed to the sections a club role holds', async () => {
      sectionLimit.mockReturnValue([1]);

      await service.getClubDelivery('u', ORION.id, {}, {}, NOW);

      expect(prisma.club_sections.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            AND: [
              { main_club_id: ORION.id, club_section_id: { in: [1] } },
              expect.objectContaining({ main_club_id: { not: null } }),
            ],
          },
        }),
      );
      expect(prisma.ecclesiastical_years.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            club_enrollments: {
              some: { club_section: { main_club_id: ORION.id } },
            },
          }),
        }),
      );
    });

    it('the district pastor sees every section of the club', async () => {
      sectionLimit.mockReturnValue([1]);

      await service.getClubDelivery(
        'u',
        ORION.id,
        {},
        { pastorDistrictGrant: true },
        NOW,
      );

      expect(prisma.club_sections.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            AND: [
              { main_club_id: ORION.id },
              expect.objectContaining({ main_club_id: { not: null } }),
            ],
          },
        }),
      );
    });

    it('a requested year skips the year lookup', async () => {
      await service.getClubDelivery(
        'u',
        ORION.id,
        { ecclesiastical_year_id: 1 },
        {},
        NOW,
      );
      expect(prisma.ecclesiastical_years.findMany).not.toHaveBeenCalled();
      expect(prisma.ecclesiastical_years.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { year_id: 1 } }),
      );
    });

    it('refuses coordinator-only actors and unknown clubs', async () => {
      coordinatorOnly.mockReturnValueOnce(true);
      await expect(
        service.getClubDelivery('u', ORION.id, {}, {}, NOW),
      ).rejects.toMatchObject({ code: ErrorCode.PERIODIC_REPORTS_FORBIDDEN });

      prisma.clubs.findUnique.mockResolvedValueOnce(null);
      await expect(
        service.getClubDelivery('u', 999, {}, {}, NOW),
      ).rejects.toMatchObject({ code: ErrorCode.CLUB_NOT_FOUND });
    });
  });
});

describe('ReportsDeliveryController routes', () => {
  const proto = ReportsDeliveryController.prototype as any;
  const perms = (handler: unknown) =>
    Reflect.getMetadata(PERMISSIONS_KEY, handler as object).permissions;
  const resource = (handler: unknown) =>
    Reflect.getMetadata(AUTHORIZATION_RESOURCE_KEY, handler as object);

  it('reads need reports:read; generating the missing ones needs reports:update', () => {
    expect(perms(proto.getSummary)).toEqual(['reports:read']);
    expect(perms(proto.listSections)).toEqual(['reports:read']);
    expect(perms(proto.getPeriodicSection)).toEqual(['reports:read']);
    expect(perms(proto.getClubDelivery)).toEqual(['reports:read']);
    expect(perms(proto.generateMissing)).toEqual(['reports:update']);
  });

  it('the club delivery is bound to the club like the club report routes', () => {
    expect(resource(proto.getClubDelivery)).toEqual({
      type: 'club',
      clubIdParam: 'clubId',
      pastorDistrict: true,
    });
  });

  it('the periodic detail is bound to the section', () => {
    expect(resource(proto.getPeriodicSection)).toEqual({
      type: 'club_section',
      idParam: 'sectionId',
      coordinatorSections: true,
    });
    expect(resource(proto.getSummary)).toEqual({ type: 'active_assignment' });
  });
});
