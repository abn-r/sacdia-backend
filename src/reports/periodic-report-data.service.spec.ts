import {
  PeriodicReportDataService,
  parseFreezeGraceDays,
  resolveApplicableMonths,
  sectionOwesPeriodicReport,
} from './periodic-report-data.service';
import {
  ecclesiasticalYearPeriod,
  quarterPeriod,
} from './periodic-report-period';

function build(overrides: Record<string, unknown> = {}) {
  const prisma: any = {
    system_config: { findUnique: jest.fn().mockResolvedValue(null) },
    club_role_assignments: { findMany: jest.fn().mockResolvedValue([]) },
    users_honors: { findMany: jest.fn().mockResolvedValue([]) },
    activities: { findMany: jest.fn().mockResolvedValue([]) },
    monthly_reports: { findMany: jest.fn().mockResolvedValue([]) },
    camporee_clubs: { findMany: jest.fn().mockResolvedValue([]) },
    club_sections: {
      findUnique: jest.fn().mockResolvedValue({
        club_section_id: 7,
        club_type_id: 3,
        main_club_id: 10,
        active: true,
        created_at: new Date('2020-01-01T00:00:00Z'),
        club_types: { name: 'Conquistadores' },
      }),
    },
    ...overrides,
  };
  const finance: any = {
    aggregate: jest.fn().mockResolvedValue({
      income: 0,
      expenses: 0,
      net: 0,
      movements: 0,
      balance: 0,
    }),
    aggregateMonthTotals: jest.fn().mockResolvedValue([]),
  };
  return {
    prisma,
    finance,
    service: new PeriodicReportDataService(prisma, finance),
  };
}

/** Members query answers one person; the board query (role filter) none. */
function membersOnly(prisma: any) {
  prisma.club_role_assignments.findMany.mockImplementation(async (args: any) =>
    args.where.roles ? [] : [{ user_id: 'u1' }],
  );
}

describe('PeriodicReportDataService', () => {
  const q2 = quarterPeriod(2026, 2);

  it('feeds EVERY figure the same single section ([sectionId]), never the rest of the club', async () => {
    const { prisma, finance, service } = build();
    membersOnly(prisma);

    await service.compute(7, q2);

    // members + board
    for (const [args] of prisma.club_role_assignments.findMany.mock.calls) {
      expect(args.where.club_section_id).toEqual({ in: [7] });
    }
    expect(prisma.activities.findMany.mock.calls[0][0].where.OR[0]).toEqual({
      club_section_id: 7,
    });
    expect(finance.aggregateMonthTotals.mock.calls[0][0]).toEqual([7]);
    expect(finance.aggregate.mock.calls[0][0]).toEqual([7]);
    for (const [args] of prisma.monthly_reports.findMany.mock.calls) {
      expect(args.where.club_enrollment).toEqual({
        club_section_id: { in: [7] },
      });
    }
    expect(
      prisma.camporee_clubs.findMany.mock.calls[0][0].where.club_section_id,
    ).toEqual({ in: [7] });
  });

  it('describes the section: id, club type id and the club type name', async () => {
    const { service } = build();

    const data = await service.compute(7, q2);

    expect(data.section).toEqual({
      club_section_id: 7,
      club_type_id: 3,
      name: 'Conquistadores',
    });
  });

  it('a missing section (or one without a club) answers 404', async () => {
    const { prisma, service } = build();
    prisma.club_sections.findUnique.mockResolvedValueOnce(null);
    await expect(service.compute(99, q2)).rejects.toMatchObject({
      code: 'CLUB_SECTION_NOT_FOUND',
    });
    prisma.club_sections.findUnique.mockResolvedValueOnce({
      club_section_id: 7,
      club_type_id: 3,
      main_club_id: null,
      active: true,
      created_at: null,
      club_types: { name: 'X' },
    });
    await expect(service.compute(7, q2)).rejects.toMatchObject({
      code: 'CLUB_SECTION_NOT_FOUND',
    });
  });

  describe('opening balance', () => {
    it('is the closing balance minus the net of the period', async () => {
      const { finance, service } = build();
      finance.aggregate.mockResolvedValue({
        income: 900,
        expenses: 400,
        net: 500,
        movements: 6,
        balance: 4200,
      });

      const data = await service.compute(7, q2);

      expect(data.openingBalance).toBe(3700);
    });

    it('equals the closing balance when the section had no movements before', async () => {
      const { finance, service } = build();
      finance.aggregate.mockResolvedValue({
        income: 300,
        expenses: 100,
        net: 200,
        movements: 2,
        balance: 200,
      });

      expect((await service.compute(7, q2)).openingBalance).toBe(0);
    });

    it('can be negative (a section that started in debt)', async () => {
      const { finance, service } = build();
      finance.aggregate.mockResolvedValue({
        income: 0,
        expenses: 50,
        net: -50,
        movements: 1,
        balance: -80,
      });

      expect((await service.compute(7, q2)).openingBalance).toBe(-30);
    });
  });

  describe('months_applicable', () => {
    const sectionCreated = (iso: string, active = true) => ({
      club_sections: {
        findUnique: jest.fn().mockResolvedValue({
          club_section_id: 7,
          club_type_id: 3,
          main_club_id: 10,
          active,
          created_at: new Date(iso),
          club_types: { name: 'Guías Mayores' },
        }),
      },
    });

    it('every month applies to a section that existed before the period', async () => {
      const { service } = build();
      expect((await service.compute(7, q2)).monthsApplicable).toEqual(
        q2.months,
      );
    });

    it('a section enabled mid-quarter owes its month and the later ones, not the earlier', async () => {
      // 5 May at midday: May and June apply, April does not.
      const { service } = build(sectionCreated('2026-05-05T18:00:00Z'));
      expect((await service.compute(7, q2)).monthsApplicable).toEqual([
        { year: 2026, month: 5 },
        { year: 2026, month: 6 },
      ]);
    });

    it('a section enabled on 3 September applies only from September (Guías Mayores case)', async () => {
      const q3 = quarterPeriod(2026, 3);
      const { service } = build(sectionCreated('2026-09-03T15:00:00Z'));
      expect((await service.compute(7, q3)).monthsApplicable).toEqual([
        { year: 2026, month: 9 },
      ]);
    });

    it('uses the Mexico City month: 01:00Z on the 1st is still the previous month there', async () => {
      // 2026-07-01T01:00Z is 2026-06-30 19:00 in Mexico City: June applies.
      const { service } = build(sectionCreated('2026-07-01T01:00:00Z'));
      expect((await service.compute(7, q2)).monthsApplicable).toEqual([
        { year: 2026, month: 6 },
      ]);
    });

    it('a monthly report in a month wins over the creation date (any status)', async () => {
      const { prisma, service } = build(sectionCreated('2026-06-10T00:00:00Z'));
      prisma.monthly_reports.findMany.mockImplementation(async (args: any) =>
        args.where.status === 'submitted' ? [] : [{ year: 2026, month: 4 }],
      );

      expect((await service.compute(7, q2)).monthsApplicable).toEqual([
        { year: 2026, month: 4 },
        { year: 2026, month: 6 },
      ]);
      // The probe covers every status: it does not filter by status.
      const probe = prisma.monthly_reports.findMany.mock.calls.find(
        ([args]: any[]) => args.where.status === undefined,
      );
      expect(probe).toBeDefined();
    });

    it('an annual period spans the ecclesiastical year months', async () => {
      const year = ecclesiasticalYearPeriod({
        start_date: new Date('2025-10-01T00:00:00Z'),
        end_date: new Date('2026-09-30T00:00:00Z'),
      });
      const { service } = build(sectionCreated('2026-03-15T00:00:00Z'));

      const months = (await service.compute(7, year)).monthsApplicable;

      expect(months[0]).toEqual({ year: 2026, month: 3 });
      expect(months).toHaveLength(7);
    });

    it('resolveApplicableMonths without a creation date applies every month', () => {
      expect(resolveApplicableMonths(q2.months, new Set(), null)).toEqual(
        q2.months,
      );
    });
  });

  describe('sectionOwesPeriodicReport (the cron rule)', () => {
    const created = new Date('2020-01-01T00:00:00Z');

    it('active with an applicable month: yes', () => {
      expect(
        sectionOwesPeriodicReport(
          { active: true, created_at: created },
          q2.months,
          new Set(),
        ),
      ).toBe(true);
    });

    it('no applicable month: no, even with an active section', () => {
      expect(
        sectionOwesPeriodicReport(
          { active: true, created_at: new Date('2026-08-01T00:00:00Z') },
          q2.months,
          new Set(),
        ),
      ).toBe(false);
    });

    it('inactive without monthly reports in the period: no', () => {
      expect(
        sectionOwesPeriodicReport(
          { active: false, created_at: created },
          q2.months,
          new Set(),
        ),
      ).toBe(false);
    });

    it('inactive but with monthly reports in the period: yes', () => {
      expect(
        sectionOwesPeriodicReport(
          { active: false, created_at: created },
          q2.months,
          new Set(['2026-5']),
        ),
      ).toBe(true);
    });
  });

  it('uses half-open ranges so the last day of the period counts', async () => {
    const { prisma, service } = build();
    membersOnly(prisma);

    await service.compute(7, q2);

    const members =
      prisma.club_role_assignments.findMany.mock.calls[0][0].where;
    expect(members.start_date).toEqual({
      lt: new Date('2026-07-01T00:00:00Z'),
    });
    expect(members.AND).toContainEqual({
      OR: [
        { end_date: null },
        { end_date: { gte: new Date('2026-04-01T00:00:00Z') } },
      ],
    });
    expect(prisma.users_honors.findMany.mock.calls[0][0].where.date).toEqual({
      gte: new Date('2026-04-01T00:00:00Z'),
      lt: new Date('2026-07-01T00:00:00Z'),
    });
    // activity_date is a DATE column: UTC-midnight bounds, last day included.
    expect(
      prisma.activities.findMany.mock.calls[0][0].where.activity_date,
    ).toEqual({
      gte: new Date('2026-04-01T00:00:00Z'),
      lt: new Date('2026-07-01T00:00:00Z'),
    });
  });

  it('the board of the period does not require an active assignment', async () => {
    const { prisma, service } = build();

    await service.compute(7, q2);

    const boardWhere = prisma.club_role_assignments.findMany.mock.calls.find(
      ([args]: any[]) => args.where.roles,
    )[0].where;
    expect(boardWhere).not.toHaveProperty('active');
    expect(boardWhere).not.toHaveProperty('ecclesiastical_year_id');
    expect(boardWhere.start_date).toEqual({
      lt: new Date('2026-07-01T00:00:00Z'),
    });
  });

  it('lists a former board member and a successor, one entry per person and role', async () => {
    const { prisma, service } = build();
    const user = (id: string, name: string) => ({
      user_id: id,
      name,
      paternal_last_name: 'X',
      maternal_last_name: null,
    });
    prisma.club_role_assignments.findMany.mockImplementation(
      async (args: any) =>
        args.where.roles
          ? [
              { users: user('u2', 'Beto'), roles: { role_name: 'secretary' } },
              { users: user('u1', 'Ana'), roles: { role_name: 'director' } },
              { users: user('u3', 'Carla'), roles: { role_name: 'director' } },
              // same person and role in two sections/rows: once
              { users: user('u1', 'Ana'), roles: { role_name: 'director' } },
            ]
          : [],
    );

    const data = await service.compute(7, q2);

    expect(data.directiva.map((m) => `${m.role}:${m.user_id}`)).toEqual([
      'director:u1',
      'director:u3',
      'secretary:u2',
    ]);
  });

  describe('finance months', () => {
    const month = (m: number, income: number, expenses: number, n: number) => ({
      year: 2026,
      month: m,
      income,
      expenses,
      net: income - expenses,
      movements: n,
    });

    it('nulls the months before the section existed and adds up to the totals otherwise', async () => {
      // Created 5 May: May and June apply, April does not.
      const { finance, service } = build({
        club_sections: {
          findUnique: jest.fn().mockResolvedValue({
            club_section_id: 7,
            club_type_id: 3,
            main_club_id: 10,
            active: true,
            created_at: new Date('2026-05-05T18:00:00Z'),
            club_types: { name: 'Conquistadores' },
          }),
        },
      });
      finance.aggregateMonthTotals.mockResolvedValue([
        month(4, 0, 0, 0),
        month(5, 300, 100, 3),
        month(6, 200, 50, 2),
      ]);
      finance.aggregate.mockResolvedValue({
        income: 500,
        expenses: 150,
        net: 350,
        movements: 5,
        balance: 350,
      });

      const data = await service.compute(7, q2);

      expect(data.financeMonths).toEqual([
        {
          year: 2026,
          month: 4,
          applicable: false,
          income: null,
          expenses: null,
          net: null,
          transactions: null,
        },
        {
          year: 2026,
          month: 5,
          applicable: true,
          income: 300,
          expenses: 100,
          net: 200,
          transactions: 3,
        },
        {
          year: 2026,
          month: 6,
          applicable: true,
          income: 200,
          expenses: 50,
          net: 150,
          transactions: 2,
        },
      ]);
      const applicable = data.financeMonths.filter((m) => m.applicable);
      const sum = (pick: (m: (typeof applicable)[number]) => number | null) =>
        applicable.reduce((acc, m) => acc + (pick(m) ?? 0), 0);
      expect(sum((m) => m.income)).toBe(data.finance.income);
      expect(sum((m) => m.expenses)).toBe(data.finance.expenses);
      expect(sum((m) => m.net)).toBe(data.finance.net);
      expect(sum((m) => m.transactions)).toBe(data.finance.movements);
      expect(finance.aggregateMonthTotals).toHaveBeenCalledWith(
        [7],
        { year: 2026, month: 4 },
        { year: 2026, month: 6 },
      );
    });

    it('an applicable month without movements is zero, not null', async () => {
      const { service } = build();
      const data = await service.compute(7, q2);
      expect(data.financeMonths).toHaveLength(3);
      expect(data.financeMonths[0]).toMatchObject({
        applicable: true,
        income: 0,
        expenses: 0,
        net: 0,
        transactions: 0,
      });
    });
  });

  describe('activities of the period', () => {
    const row = (over: Record<string, unknown>) => ({
      activity_id: 1,
      activity_date: new Date('2026-05-10T00:00:00Z'),
      name: 'Campamento',
      is_joint: false,
      attendees: null,
      club_section_id: 7,
      ...over,
    });

    it('asks for active activities of the period the section takes part in (owner or active instance)', async () => {
      const { prisma, service } = build();

      await service.compute(7, q2);

      const where = prisma.activities.findMany.mock.calls[0][0].where;
      expect(where.active).toBe(true);
      // A joint activity of another section is listed only when this section
      // has an active instance in it.
      expect(where.OR).toEqual([
        { club_section_id: 7 },
        { activity_instances: { some: { club_section_id: 7, active: true } } },
      ]);
      expect(prisma.activities.findMany.mock.calls[0][0].orderBy[0]).toEqual({
        activity_date: 'asc',
      });
    });

    it('a joint activity counts only this section members, also when this section owns it', async () => {
      const { prisma, service } = build();
      membersOnly(prisma); // the only member is u1
      prisma.activities.findMany.mockResolvedValue([
        row({
          activity_id: 5,
          is_joint: true,
          club_section_id: 7,
          attendees: ['u1', 'x1', 'x2'],
        }),
        row({ activity_id: 6, is_joint: false, attendees: ['u1', 'x1'] }),
        row({ activity_id: 7, is_joint: true, attendees: [] }),
        row({ activity_id: 8, is_joint: false, attendees: [] }),
      ]);

      const data = await service.compute(7, q2);

      expect(
        data.activities.map(({ activity_id, attendees }) => ({
          activity_id,
          attendees,
        })),
      ).toEqual([
        { activity_id: 5, attendees: 1 },
        { activity_id: 6, attendees: 2 },
        { activity_id: 7, attendees: 0 },
        { activity_id: 8, attendees: 0 },
      ]);
    });

    it('counts own attendees as listed and narrows club-wide ones to this section members', async () => {
      const { prisma, service } = build();
      membersOnly(prisma); // the only member is u1
      prisma.activities.findMany.mockResolvedValue([
        row({ activity_id: 1, attendees: ['u1', 'x1', 'x2'] }),
        row({
          activity_id: 2,
          name: 'Gran evento',
          is_joint: true,
          club_section_id: 8,
          attendees: ['u1', 'x1', 'x2'],
        }),
        row({ activity_id: 3, is_joint: true, club_section_id: 8 }),
        row({ activity_id: 4, attendees: { not: 'an array' } }),
      ]);

      const data = await service.compute(7, q2);

      expect(data.activities).toEqual([
        {
          activity_id: 1,
          date: '2026-05-10',
          name: 'Campamento',
          club_wide: false,
          attendees: 3,
        },
        {
          activity_id: 2,
          date: '2026-05-10',
          name: 'Gran evento',
          club_wide: true,
          attendees: 1,
        },
        {
          activity_id: 3,
          date: '2026-05-10',
          name: 'Campamento',
          club_wide: true,
          attendees: null,
        },
        {
          activity_id: 4,
          date: '2026-05-10',
          name: 'Campamento',
          club_wide: false,
          attendees: null,
        },
      ]);
    });
  });

  it('counts distinct counselors and instructors of the period', async () => {
    const { prisma, service } = build();
    prisma.club_role_assignments.findMany.mockImplementation(
      async (args: any) =>
        args.where.roles?.role_name?.in?.includes('counselor')
          ? [
              { user_id: 'a', roles: { role_name: 'counselor' } },
              { user_id: 'a', roles: { role_name: 'counselor' } },
              { user_id: 'b', roles: { role_name: 'counselor' } },
              { user_id: 'a', roles: { role_name: 'instructor' } },
            ]
          : [],
    );

    const data = await service.compute(7, q2);

    expect(data.staff).toEqual({ counselors: 2, instructors: 1 });
  });

  it('carries the gender of each board member', async () => {
    const { prisma, service } = build();
    prisma.club_role_assignments.findMany.mockImplementation(
      async (args: any) =>
        args.where.roles?.role_name?.in?.includes('director')
          ? [
              {
                users: {
                  user_id: 'u1',
                  name: 'Ana',
                  paternal_last_name: 'X',
                  maternal_last_name: null,
                  gender: 'F',
                },
                roles: { role_name: 'director' },
              },
              {
                users: {
                  user_id: 'u2',
                  name: 'Beto',
                  paternal_last_name: 'X',
                  maternal_last_name: null,
                  gender: null,
                },
                roles: { role_name: 'secretary' },
              },
            ]
          : [],
    );

    const data = await service.compute(7, q2);

    expect(data.directiva.map((m) => m.gender)).toEqual(['F', null]);
  });

  it('asks only for SUBMITTED monthly reports of the months of the period', async () => {
    const { prisma, service } = build();

    await service.compute(7, q2);

    const where = prisma.monthly_reports.findMany.mock.calls[0][0].where;
    expect(where.status).toBe('submitted');
    expect(where.OR).toEqual([
      { year: 2026, month: 4 },
      { year: 2026, month: 5 },
      { year: 2026, month: 6 },
    ]);
  });

  it('aggregates what the monthly reports return and null-fills when there are none', async () => {
    const { prisma, service } = build();
    expect((await service.compute(7, q2)).monthly.baptized).toBeNull();

    prisma.monthly_reports.findMany.mockResolvedValue([
      {
        year: 2026,
        month: 5,
        manual_data: {
          planning_meetings: 2,
          parent_meetings: 0,
          youth_council_attendance: 0,
          church_board_attendance: 0,
          soul_target: 4,
          baptized_this_month: 3,
          total_baptized: 9,
          club_participation_description: null,
          community_service_description: null,
          certificates_delivered: true,
        },
      },
    ]);
    const data = await service.compute(7, q2);
    expect(data.monthly).toMatchObject({
      months_submitted: 1,
      planning_meetings: 2,
      baptized: 3,
      total_baptized: 9,
      certificates_delivered: true,
    });
  });

  it('counts DISTINCT camporees (local and union) registered by the sections', async () => {
    const { prisma, service } = build();
    prisma.camporee_clubs.findMany.mockResolvedValue([
      { camporee_id: 1, union_camporee_id: null },
      { camporee_id: 1, union_camporee_id: null }, // second section, same camporee
      { camporee_id: null, union_camporee_id: 1 }, // union id 1 is not local id 1
    ]);

    const data = await service.compute(7, q2);

    expect(data.camporeesAttended).toBe(2);
    const where = prisma.camporee_clubs.findMany.mock.calls[0][0].where;
    expect(where.status).toEqual({ in: ['registered', 'approved'] });
    expect(where.active).toBe(true);
    const dates = {
      active: true,
      start_date: {
        gte: new Date('2026-04-01T00:00:00Z'),
        lt: new Date('2026-07-01T00:00:00Z'),
      },
    };
    expect(where.OR).toEqual([
      { local_camporees: { is: dates } },
      { union_camporees: { is: dates } },
    ]);
  });

  it('finance covers the first to the last month of the period', async () => {
    const { finance, service } = build();
    await service.compute(7, q2);
    expect(finance.aggregate).toHaveBeenCalledWith([7], {
      from: { year: 2026, month: 4 },
      to: { year: 2026, month: 6 },
    });
  });

  describe('grace days', () => {
    it.each([
      ['15', 15],
      ['0', 0],
      ['30', 30],
      [undefined, 15],
      [null, 15],
      ['', 15],
      ['abc', 15],
      ['-3', 15],
      ['2.5', 15],
    ])('parses %p as %p', (raw, expected) => {
      expect(parseFreezeGraceDays(raw as string | undefined)).toBe(expected);
    });

    it('reads reports.periodic_freeze_grace_days from system_config', async () => {
      const { prisma, service } = build();
      prisma.system_config.findUnique.mockResolvedValue({ config_value: '20' });

      await expect(service.getFreezeGraceDays()).resolves.toBe(20);
      expect(prisma.system_config.findUnique).toHaveBeenCalledWith({
        where: { config_key: 'reports.periodic_freeze_grace_days' },
      });
    });
  });
});
