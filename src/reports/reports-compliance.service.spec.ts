import { AUTHORIZATION_RESOURCE_KEY } from '../common/decorators/authorization-resource.decorator';
import { PERMISSIONS_KEY } from '../common/decorators/permissions.decorator';
import { ErrorCode } from '../common/errors/error-codes';
import { ReportsComplianceController } from './reports-compliance.controller';
import {
  classifyPeriod,
  monthlyPeriods,
  quarterlyPeriods,
  ReportsComplianceService,
} from './reports-compliance.service';

const YEAR = {
  year_id: 1,
  start_date: new Date('2026-01-01T00:00:00.000Z'),
  end_date: new Date('2026-12-31T00:00:00.000Z'),
};

const coordinatorProfile = () =>
  ({
    authorization: {
      grants: {
        global_roles: [
          {
            role_name: 'coordinator',
            permissions: ['reports:read', 'reports:download'],
          },
        ],
        club_assignments: [],
      },
      active_assignment: { assignment_id: null },
      effective: { scope: { global: {} } },
    },
  }) as any;

const adminProfile = () =>
  ({
    authorization: {
      grants: {
        global_roles: [
          { role_name: 'super-admin', permissions: ['reports:read'] },
        ],
        club_assignments: [],
      },
      active_assignment: { assignment_id: null },
      effective: { scope: { global: {} } },
    },
  }) as any;

const divisionProfile = (divisionId?: number, role = 'director-dia') =>
  ({
    authorization: {
      grants: {
        global_roles: [{ role_name: role, permissions: ['reports:read'] }],
        club_assignments: [],
      },
      active_assignment: { assignment_id: null },
      effective: {
        scope: {
          global:
            divisionId === undefined
              ? {}
              : { division: { id: divisionId, name: 'DIA' } },
        },
      },
    },
  }) as any;

const unionProfile = (unionId: number) =>
  ({
    authorization: {
      grants: {
        global_roles: [
          { role_name: 'director-union', permissions: ['reports:read'] },
        ],
        club_assignments: [],
      },
      active_assignment: { assignment_id: null },
      effective: { scope: { global: { union: { id: unionId, name: 'U' } } } },
    },
  }) as any;

const section = (
  clubSectionId: number,
  clubId: number,
  clubName: string,
  clubTypeId = 2,
  createdAt: Date | null = new Date('2020-01-01T00:00:00.000Z'),
) => ({
  club_section_id: clubSectionId,
  club_type_id: clubTypeId,
  created_at: createdAt,
  club_types: { name: clubTypeId === 2 ? 'Conquistadores' : 'Aventureros' },
  clubs: {
    club_id: clubId,
    name: clubName,
    local_field_id: 50,
    local_fields: { name: 'Campo Norte' },
  },
});

function setup({
  profile = coordinatorProfile(),
  coordinatorSections = [22, 23],
  sections = [section(22, 10, 'Amanecer'), section(23, 11, 'Brisas')],
  enrollments = [] as unknown[],
  quarterly = [] as unknown[],
  annual = [] as unknown[],
  monthlyReported = [] as unknown[],
  yearEnrollments,
  dueDay = '5',
}: {
  profile?: any;
  coordinatorSections?: number[];
  sections?: unknown[];
  enrollments?: unknown[];
  quarterly?: unknown[];
  annual?: unknown[];
  /** Monthly reports (any status) the compliance rule probes per section. */
  monthlyReported?: unknown[];
  /** Enrollments of the year by status; default: every section active. */
  yearEnrollments?: {
    club_section_id: number;
    ecclesiastical_year_id: number;
    status: string;
  }[];
  dueDay?: string | null;
} = {}) {
  const prisma = {
    ecclesiastical_years: {
      findFirst: jest.fn().mockResolvedValue(YEAR),
      findUnique: jest.fn().mockResolvedValue(YEAR),
      findMany: jest.fn().mockResolvedValue([YEAR]),
    },
    system_config: {
      findUnique: jest
        .fn()
        .mockResolvedValue(dueDay === null ? null : { config_value: dueDay }),
    },
    club_sections: { findMany: jest.fn().mockResolvedValue(sections) },
    club_enrollments: {
      // The operating-sections query filters by year ids; the monthly count
      // reads the active enrollments with their reports.
      findMany: jest.fn(async ({ where }: any) =>
        where.ecclesiastical_year_id?.in
          ? (
              yearEnrollments ??
              (sections as { club_section_id: number }[]).map((s) => ({
                club_section_id: s.club_section_id,
                ecclesiastical_year_id: YEAR.year_id,
                status: 'active',
              }))
            ).filter((row) => where.status.in.includes(row.status))
          : enrollments,
      ),
    },
    monthly_reports: { findMany: jest.fn().mockResolvedValue(monthlyReported) },
    quarterly_reports: { findMany: jest.fn().mockResolvedValue(quarterly) },
    annual_reports: { findMany: jest.fn().mockResolvedValue(annual) },
  };
  const coordination = {
    getEffectiveCoordinatorSectionIds: jest
      .fn()
      .mockResolvedValue(coordinatorSections),
  };
  const service = new ReportsComplianceService(
    prisma as any,
    { resolveUserAuthorization: jest.fn().mockResolvedValue(profile) } as any,
    coordination as any,
  );
  return { service, prisma, coordination };
}

describe('report period helpers', () => {
  it('enumerates the 12 months of a calendar year with a due date on day N of the next month', () => {
    const months = monthlyPeriods(YEAR.start_date, YEAR.end_date, 5);

    expect(months).toHaveLength(12);
    expect(months[0]).toEqual({
      year: 2026,
      index: 1,
      endsAt: new Date('2026-02-01T00:00:00.000Z'),
      dueAt: new Date('2026-02-05T23:00:00.000Z'),
    });
    expect(months[11].dueAt).toEqual(new Date('2027-01-05T23:00:00.000Z'));
  });

  it('the month that contains end_date is due when the year closes (E + 1)', () => {
    const months = monthlyPeriods(YEAR.start_date, YEAR.end_date, 5, YEAR);

    expect(months[10].dueAt).toEqual(new Date('2026-12-05T23:00:00.000Z'));
    // 2027-01-01 00:00 in Mexico City.
    expect(months[11].dueAt).toEqual(new Date('2027-01-01T06:00:00.000Z'));
  });

  it('enumerates the 4 quarters of the ecclesiastical year', () => {
    const quarters = quarterlyPeriods(YEAR, 5);

    expect(quarters.map((q) => q.index)).toEqual([1, 2, 3, 4]);
    expect(quarters[0].endsAt).toEqual(new Date('2026-04-01T00:00:00.000Z'));
    expect(quarters[0].dueAt).toEqual(new Date('2026-04-05T23:00:00.000Z'));
    expect(quarters[3].dueAt).toEqual(new Date('2027-01-01T06:00:00.000Z'));
  });

  it('counts quarters from the start of a year that does not start in January', () => {
    const quarters = quarterlyPeriods(
      {
        start_date: new Date('2025-10-01T00:00:00.000Z'),
        end_date: new Date('2026-09-30T00:00:00.000Z'),
      },
      5,
    );

    expect(quarters[0]).toEqual(
      expect.objectContaining({
        year: 2025,
        index: 1,
        endsAt: new Date('2026-01-01T00:00:00.000Z'),
        dueAt: new Date('2026-01-05T23:00:00.000Z'),
      }),
    );
    expect(quarters[0].months).toEqual([
      { year: 2025, month: 10 },
      { year: 2025, month: 11 },
      { year: 2025, month: 12 },
    ]);
    expect(quarters[3].dueAt).toEqual(new Date('2026-10-01T06:00:00.000Z'));
  });

  it('classifies a period: open / pending until due / overdue after / submitted always', () => {
    const period = {
      endsAt: new Date('2026-04-01T00:00:00.000Z'),
      dueAt: new Date('2026-04-05T23:00:00.000Z'),
    };

    expect(classifyPeriod(period, false, new Date('2026-03-20'))).toBe(
      'not_due',
    );
    expect(classifyPeriod(period, false, new Date('2026-04-03'))).toBe(
      'pending',
    );
    expect(classifyPeriod(period, false, new Date('2026-04-06'))).toBe(
      'overdue',
    );
    expect(classifyPeriod(period, true, new Date('2026-03-20'))).toBe(
      'submitted',
    );
  });
});

describe('ReportsComplianceService', () => {
  const NOW = new Date('2026-04-03T12:00:00.000Z');

  it('limits a coordinator to the sections of their coordinator scope', async () => {
    const { service, prisma, coordination } = setup();

    await service.getCompliance('coord-user', {}, NOW);

    expect(coordination.getEffectiveCoordinatorSectionIds).toHaveBeenCalledWith(
      'coord-user',
    );
    expect(prisma.club_sections.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          active: true,
          AND: [{ clubs: { is: { active: true } } }],
          club_section_id: { in: [22, 23] },
        },
      }),
    );
    expect(prisma.club_enrollments.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          ecclesiastical_year_id: 1,
          club_section_id: { in: [22, 23] },
          status: { in: ['active', 'closed'] },
        },
      }),
    );
    expect(prisma.quarterly_reports.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          club_section_id: { in: [22, 23] },
          ecclesiastical_year_id: 1,
        }),
      }),
    );
    expect(prisma.annual_reports.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          club_section_id: { in: [22, 23] },
          ecclesiastical_year_id: 1,
        },
      }),
    );
  });

  it('counts monthly reports delivered without club data as submitted_empty', async () => {
    const { service } = setup({
      enrollments: [
        {
          club_enrollment_id: 'e-22',
          club_section_id: 22,
          monthly_reports: [
            { year: 2026, month: 1, status: 'submitted', manual_data: null },
            {
              year: 2026,
              month: 2,
              status: 'submitted',
              manual_data: { manual_data_id: 'm-2' },
            },
          ],
        },
      ],
    });

    const data = await service.getCompliance('coord-user', {}, NOW);

    expect(data.items[0].monthly).toEqual(
      expect.objectContaining({ submitted: 2, submitted_empty: 1 }),
    );
    expect(data.totals.monthly.submitted_empty).toBe(1);
  });

  it('without an active year, reads the last year that ended', async () => {
    const { service, prisma } = setup();
    prisma.ecclesiastical_years.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(YEAR);

    await service.getCompliance(
      'coord-user',
      {},
      new Date('2027-01-10T12:00:00Z'),
    );

    expect(prisma.ecclesiastical_years.findFirst).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: { end_date: { lt: new Date('2027-01-10T00:00:00.000Z') } },
        orderBy: { end_date: 'desc' },
      }),
    );
  });

  it('a coordinator without assignments is 403 ADMIN_USER_SCOPE_MISSING', async () => {
    const { service, prisma } = setup({ coordinatorSections: [] });

    await expect(
      service.getCompliance('coord-user', {}, NOW),
    ).rejects.toMatchObject({ code: ErrorCode.ADMIN_USER_SCOPE_MISSING });
    expect(prisma.club_sections.findMany).not.toHaveBeenCalled();
  });

  it('a coordinator cannot widen the scope with territory filters', async () => {
    const { service, prisma } = setup();

    await service.getCompliance(
      'coord-user',
      { localFieldId: 999, unionId: 999, divisionId: 999 },
      NOW,
    );

    const where = prisma.club_sections.findMany.mock.calls[0][0].where;
    expect(where.club_section_id).toEqual({ in: [22, 23] });
    expect(where.clubs).toBeUndefined();
  });

  it('a month closed undelivered by the year end is neither expected nor overdue', async () => {
    const build = (janStatus: string) =>
      setup({
        enrollments: [
          {
            club_enrollment_id: 'e-22',
            club_section_id: 22,
            monthly_reports: [
              { year: 2026, month: 1, status: janStatus },
              { year: 2026, month: 2, status: 'submitted' },
            ],
          },
        ],
      });

    const late = await build('draft').service.getCompliance(
      'coord-user',
      {},
      NOW,
    );
    const closed = await build('closed_undelivered').service.getCompliance(
      'coord-user',
      {},
      NOW,
    );

    expect(closed.items[0].monthly.expected).toBe(
      late.items[0].monthly.expected - 1,
    );
    expect(closed.items[0].monthly.overdue).toBe(
      late.items[0].monthly.overdue - 1,
    );
    expect(closed.items[0].monthly.submitted).toBe(1);
  });

  it('monthly totals read only the enrolled sections', async () => {
    const { service, prisma } = setup();

    await service.getCompliance('coord-user', {}, NOW);

    const monthly = prisma.club_enrollments.findMany.mock.calls
      .map(([args]: any[]) => args)
      .find((args) => args.select.monthly_reports);
    expect(monthly.where.status).toEqual({ in: ['active', 'closed'] });
  });

  it('counts submitted / pending / overdue per club, per type and per period', async () => {
    const { service } = setup({
      enrollments: [
        {
          club_enrollment_id: 'e-22',
          club_section_id: 22,
          monthly_reports: [
            { year: 2026, month: 1, status: 'submitted' },
            { year: 2026, month: 2, status: 'generated' },
            { year: 2026, month: 3, status: 'submitted' },
          ],
        },
        {
          club_enrollment_id: 'e-23',
          club_section_id: 23,
          monthly_reports: [{ year: 2026, month: 1, status: 'draft' }],
        },
      ],
      quarterly: [
        { club_section_id: 22, year: 2026, quarter: 1, status: 'finalized' },
        { club_section_id: 23, year: 2026, quarter: 1, status: 'draft' },
      ],
    });

    // 2026-04-03: Jan and Feb are past their due date (Feb 5 / Mar 5),
    // March ended on Apr 1 and is due Apr 5 (pending), April is open.
    const data = await service.getCompliance('coord-user', {}, NOW);

    const [amanecer, brisas] = data.items;
    expect(amanecer.club_name).toBe('Amanecer');
    expect(amanecer.monthly).toEqual({
      expected: 3,
      submitted: 2,
      submitted_empty: 0,
      pending: 0,
      overdue: 1,
    });
    expect(brisas.monthly).toEqual({
      expected: 3,
      submitted: 0,
      submitted_empty: 0,
      pending: 1,
      overdue: 2,
    });
    // Q1 ended Apr 1, due Apr 5.
    expect(amanecer.quarterly).toEqual({
      expected: 1,
      submitted: 1,
      submitted_empty: 0,
      pending: 0,
      overdue: 0,
    });
    expect(brisas.quarterly).toEqual({
      expected: 1,
      submitted: 0,
      submitted_empty: 0,
      pending: 1,
      overdue: 0,
    });
    // The year is still open.
    expect(amanecer.annual).toEqual({
      expected: 0,
      submitted: 0,
      submitted_empty: 0,
      pending: 0,
      overdue: 0,
    });

    expect(data.totals.clubs).toBe(2);
    expect(data.totals.monthly).toMatchObject({
      expected: 6,
      submitted: 2,
      submitted_empty: 0,
      pending: 1,
      overdue: 3,
    });
    expect(data.totals.monthly.by_period[0]).toEqual({
      year: 2026,
      month: 1,
      due_at: '2026-02-05T23:00:00.000Z',
      expected: 2,
      submitted: 1,
      submitted_empty: 0,
      pending: 0,
      overdue: 1,
    });
    expect(data.totals.monthly.by_period[3]).toMatchObject({
      month: 4,
      expected: 0,
    });
    expect(data.totals.quarterly).toMatchObject({
      expected: 2,
      submitted: 1,
      submitted_empty: 0,
      pending: 1,
      overdue: 0,
    });
    expect(data.due_day).toBe(5);
  });

  it('counts annual reports once the year is over', async () => {
    const { service } = setup({
      annual: [{ club_section_id: 22, status: 'archived' }],
    });

    const data = await service.getCompliance(
      'coord-user',
      {},
      new Date('2027-02-01T00:00:00.000Z'),
    );

    expect(data.totals.annual).toEqual({
      expected: 2,
      submitted: 1,
      submitted_empty: 0,
      pending: 0,
      overdue: 1,
    });
  });

  describe('quarterly and annual reports are per section', () => {
    const LATE = new Date('2026-04-10T12:00:00.000Z');

    it('a club with two sections expects one quarterly report per section', async () => {
      const { service } = setup({
        profile: adminProfile(),
        sections: [
          section(22, 10, 'Amanecer', 2),
          section(24, 10, 'Amanecer', 3),
        ],
        quarterly: [
          // Only the Conquistadores section delivered; matched on section id.
          { club_section_id: 22, year: 2026, quarter: 1, status: 'finalized' },
        ],
      });

      const data = await service.getCompliance('admin', {}, LATE);

      expect(data.items).toHaveLength(1);
      expect(data.items[0].quarterly).toEqual({
        expected: 2,
        submitted: 1,
        submitted_empty: 0,
        pending: 0,
        overdue: 1,
      });
      expect(data.totals.quarterly).toMatchObject({
        expected: 2,
        submitted: 1,
      });
    });

    it('a report of ANOTHER section of the club does not satisfy this one', async () => {
      const { service } = setup({
        profile: adminProfile(),
        sections: [section(22, 10, 'Amanecer')],
        quarterly: [
          { club_section_id: 99, year: 2026, quarter: 1, status: 'finalized' },
        ],
      });

      const data = await service.getCompliance('admin', {}, LATE);

      expect(data.items[0].quarterly.submitted).toBe(0);
      expect(data.items[0].quarterly.expected).toBe(1);
    });

    it('does not expect a quarter before the section existed', async () => {
      const { service } = setup({
        profile: adminProfile(),
        // Created 15 Feb: Q1 still has Feb and Mar -> expected; but a section
        // created in April owes nothing for Q1.
        sections: [
          section(22, 10, 'Amanecer', 2, new Date('2026-04-02T12:00:00.000Z')),
        ],
      });

      const data = await service.getCompliance('admin', {}, LATE);

      expect(data.items[0].quarterly.expected).toBe(0);
    });

    it('a section enabled mid-quarter still owes that quarter', async () => {
      const { service } = setup({
        profile: adminProfile(),
        sections: [
          section(22, 10, 'Amanecer', 2, new Date('2026-03-31T15:00:00.000Z')),
        ],
      });

      const data = await service.getCompliance('admin', {}, LATE);

      expect(data.items[0].quarterly.expected).toBe(1);
    });

    it('a monthly report in a month the section predates wins (counts the quarter)', async () => {
      const { service } = setup({
        profile: adminProfile(),
        sections: [
          section(22, 10, 'Amanecer', 2, new Date('2026-04-02T12:00:00.000Z')),
        ],
        monthlyReported: [
          {
            year: 2026,
            month: 2,
            club_enrollment: { club_section_id: 22 },
          },
        ],
      });

      const data = await service.getCompliance('admin', {}, LATE);

      expect(data.items[0].quarterly.expected).toBe(1);
    });

    it('only sections that owe a month of the period are expected (monthly delivery universe)', async () => {
      const { service } = setup({
        profile: adminProfile(),
        sections: [
          section(22, 10, 'Amanecer', 2),
          section(23, 11, 'Brisas', 2),
          section(24, 12, 'Cumbre', 2),
          section(25, 13, 'Delta', 2),
        ],
        // 22 active, 23 closed, 24 pending with a February report, 25 none.
        yearEnrollments: [
          { club_section_id: 22, ecclesiastical_year_id: 1, status: 'active' },
          { club_section_id: 23, ecclesiastical_year_id: 1, status: 'closed' },
          {
            club_section_id: 24,
            ecclesiastical_year_id: 1,
            status: 'pending_validation',
          },
        ],
        monthlyReported: [
          { year: 2026, month: 2, club_enrollment: { club_section_id: 24 } },
        ],
      });

      const quarter = await service.getCompliance('admin', {}, LATE);
      const expectedQ1 = Object.fromEntries(
        quarter.items.map((item) => [item.club_name, item.quarterly.expected]),
      );
      expect(expectedQ1).toEqual({
        Amanecer: 1,
        Brisas: 1,
        Cumbre: 1,
        Delta: 0,
      });

      const year = await service.getCompliance(
        'admin',
        {},
        new Date('2027-02-01T00:00:00.000Z'),
      );
      expect(year.totals.annual.expected).toBe(3);
    });

    it('a pending enrollment without reports owes no quarter', async () => {
      const { service } = setup({
        profile: adminProfile(),
        sections: [section(22, 10, 'Amanecer', 2)],
        yearEnrollments: [
          {
            club_section_id: 22,
            ecclesiastical_year_id: 1,
            status: 'pending_validation',
          },
        ],
      });

      const data = await service.getCompliance('admin', {}, LATE);

      expect(data.items[0].quarterly.expected).toBe(0);
    });

    it('annual: one expected report per section once the year is over', async () => {
      const { service } = setup({
        profile: adminProfile(),
        sections: [
          section(22, 10, 'Amanecer', 2),
          section(24, 10, 'Amanecer', 3),
        ],
        annual: [{ club_section_id: 24, status: 'finalized' }],
      });

      const data = await service.getCompliance(
        'admin',
        {},
        new Date('2027-02-01T00:00:00.000Z'),
      );

      expect(data.items[0].annual).toEqual({
        expected: 2,
        submitted: 1,
        submitted_empty: 0,
        pending: 0,
        overdue: 1,
      });
    });
  });

  it('narrows monthly and quarterly periods with month / quarter / year', async () => {
    const { service, prisma } = setup();

    const data = await service.getCompliance(
      'coord-user',
      { year: 2026, month: 2, quarter: 1 },
      NOW,
    );

    expect(data.totals.monthly.by_period.map((p) => p.month)).toEqual([2]);
    expect(data.totals.quarterly.by_period.map((p) => p.quarter)).toEqual([1]);
    expect(
      prisma.club_enrollments.findMany.mock.calls.find(
        ([args]: [{ select?: { monthly_reports?: unknown } }]) =>
          args.select?.monthly_reports,
      )[0].select.monthly_reports.where,
    ).toEqual({ OR: [{ year: 2026, month: 2 }] });
  });

  it('a super-admin sees every club (no section filter) and may narrow by territory', async () => {
    const { service, prisma, coordination } = setup({
      profile: adminProfile(),
    });

    await service.getCompliance('admin-user', { localFieldId: 7 }, NOW);

    expect(
      coordination.getEffectiveCoordinatorSectionIds,
    ).not.toHaveBeenCalled();
    const where = prisma.club_sections.findMany.mock.calls[0][0].where;
    expect(where.club_section_id).toBeUndefined();
    expect(where.clubs).toEqual({ local_field_id: 7 });
  });

  it('a division actor sees only its own division and filters only narrow it', async () => {
    const { service, prisma, coordination } = setup({
      profile: divisionProfile(5),
    });

    await service.getCompliance(
      'dia-user',
      { divisionId: 99, unionId: 20, localFieldId: 7 },
      NOW,
    );

    expect(
      coordination.getEffectiveCoordinatorSectionIds,
    ).not.toHaveBeenCalled();
    const where = prisma.club_sections.findMany.mock.calls[0][0].where;
    expect(where.clubs).toEqual({
      local_field_id: 7,
      local_fields: { union_id: 20, unions: { division_id: 5 } },
    });
  });

  it('a division actor with no filters is cut to its division', async () => {
    const { service, prisma } = setup({
      profile: divisionProfile(5, 'assistant-dia'),
    });

    await service.getCompliance('dia-user', {}, NOW);

    const where = prisma.club_sections.findMany.mock.calls[0][0].where;
    expect(where.clubs).toEqual({
      local_fields: { unions: { division_id: 5 } },
    });
  });

  it('a division actor without a derivable division is 403 ADMIN_USER_SCOPE_MISSING', async () => {
    const { service, prisma } = setup({ profile: divisionProfile() });

    await expect(
      service.getCompliance('dia-user', {}, NOW),
    ).rejects.toMatchObject({ code: ErrorCode.ADMIN_USER_SCOPE_MISSING });
    expect(prisma.club_sections.findMany).not.toHaveBeenCalled();
  });

  it('a union actor stays on its own union (unchanged)', async () => {
    const { service, prisma } = setup({ profile: unionProfile(20) });

    await service.getCompliance('union-user', { unionId: 99 }, NOW);

    const where = prisma.club_sections.findMany.mock.calls[0][0].where;
    expect(where.clubs).toEqual({ local_fields: { union_id: 20 } });
  });

  it('paginates clubs while totals cover the whole scope', async () => {
    const { service } = setup();

    const data = await service.getCompliance(
      'coord-user',
      { page: 2, limit: 1 },
      NOW,
    );

    expect(data.total).toBe(2);
    expect(data.items.map((club) => club.club_name)).toEqual(['Brisas']);
    expect(data.totals.clubs).toBe(2);
  });

  it('rejects an out-of-range month or quarter', async () => {
    const { service } = setup();

    await expect(
      service.getCompliance('coord-user', { month: 13 }, NOW),
    ).rejects.toMatchObject({ code: ErrorCode.MONTHLY_REPORT_INVALID_MONTH });
    await expect(
      service.getCompliance('coord-user', { quarter: 5 }, NOW),
    ).rejects.toMatchObject({
      code: ErrorCode.QUARTERLY_REPORT_INVALID_QUARTER,
    });
  });

  it('404 when the ecclesiastical year does not exist', async () => {
    const { service, prisma } = setup();
    prisma.ecclesiastical_years.findUnique.mockResolvedValue(null);

    await expect(
      service.getCompliance('coord-user', { ecclesiasticalYearId: 77 }, NOW),
    ).rejects.toMatchObject({ code: ErrorCode.ANNUAL_REPORT_YEAR_NOT_FOUND });
  });

  it('falls back to due day 5 when the config is missing or invalid', async () => {
    const missing = setup({ dueDay: null });
    const invalid = setup({ dueDay: '31' });

    expect((await missing.service.getCompliance('u', {}, NOW)).due_day).toBe(5);
    expect((await invalid.service.getCompliance('u', {}, NOW)).due_day).toBe(5);
  });
});

describe('ReportsComplianceController', () => {
  it('is read-only: GET guarded by reports:read on an active_assignment resource', () => {
    const handler = ReportsComplianceController.prototype.getCompliance;

    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toEqual({
      permissions: ['reports:read'],
      mode: 'all',
    });
    expect(Reflect.getMetadata(AUTHORIZATION_RESOURCE_KEY, handler)).toEqual({
      type: 'active_assignment',
    });
  });
});
