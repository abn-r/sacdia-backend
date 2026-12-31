import { AnnualReportsService } from './annual-reports.service';
import { ErrorCode } from '../common/errors/error-codes';
import { createFakeReportStore } from '../reports/fake-report-store.testing';
import type { PeriodicBaseData } from '../reports/periodic-report-data.service';
import { aggregateMonthlyData } from '../reports/periodic-monthly-data';
import { operatingTables } from '../reports/operating-sections.testing';

const utc = (iso: string) => new Date(`${iso}T00:00:00Z`);

// Ecclesiastical years that do NOT match calendar years (Oct-Sep).
const YEARS = [
  { year_id: 1, start_date: utc('2023-10-01'), end_date: utc('2024-09-30') },
  { year_id: 2, start_date: utc('2024-10-01'), end_date: utc('2025-09-30') },
  { year_id: 3, start_date: utc('2025-10-01'), end_date: utc('2026-09-30') },
];

const honor = (user: string, name: string, validate: boolean) => ({
  user_id: user,
  validate,
  users: { user_id: user, name, paternal_last_name: 'P' },
});

const baseData = (over: Partial<PeriodicBaseData> = {}): PeriodicBaseData => ({
  section: { club_section_id: 7, club_type_id: 2, name: 'Conquistadores' },
  monthsApplicable: [
    { year: 2025, month: 10 },
    { year: 2025, month: 11 },
  ],
  openingBalance: 1000,
  sectionIds: [7],
  memberCount: 5,
  directiva: [{ role: 'director', user_id: 'u1', name: 'Ana', gender: 'F' }],
  honors: [
    honor('u1', 'Ana', true),
    honor('u1', 'Ana', true),
    honor('u2', 'Beto', true),
    honor('u3', 'Carla', false),
  ],
  activities: [
    {
      activity_id: 0,
      date: '2026-04-01',
      name: 'Act 0',
      club_wide: false,
      attendees: null,
    },
    {
      activity_id: 1,
      date: '2026-04-02',
      name: 'Act 1',
      club_wide: false,
      attendees: null,
    },
    {
      activity_id: 2,
      date: '2026-04-03',
      name: 'Act 2',
      club_wide: false,
      attendees: null,
    },
    {
      activity_id: 3,
      date: '2026-04-04',
      name: 'Act 3',
      club_wide: false,
      attendees: null,
    },
    {
      activity_id: 4,
      date: '2026-04-05',
      name: 'Act 4',
      club_wide: false,
      attendees: null,
    },
    {
      activity_id: 5,
      date: '2026-04-06',
      name: 'Act 5',
      club_wide: false,
      attendees: null,
    },
    {
      activity_id: 6,
      date: '2026-04-07',
      name: 'Act 6',
      club_wide: false,
      attendees: null,
    },
    {
      activity_id: 7,
      date: '2026-04-08',
      name: 'Act 7',
      club_wide: false,
      attendees: null,
    },
    {
      activity_id: 8,
      date: '2026-04-09',
      name: 'Act 8',
      club_wide: false,
      attendees: null,
    },
  ],
  financeMonths: [
    {
      year: 2026,
      month: 4,
      applicable: true,
      income: 900,
      expenses: 400,
      net: 500,
      transactions: 6,
    },
    {
      year: 2026,
      month: 5,
      applicable: false,
      income: null,
      expenses: null,
      net: null,
      transactions: null,
    },
  ],
  staff: { counselors: 2, instructors: 1 },
  finance: {
    income: 1699,
    expenses: 170,
    net: 1529,
    movements: 4,
    balance: 2529,
  },
  monthly: aggregateMonthlyData([]),
  camporeesAttended: 2,
  ...over,
});

function build(opts: { grace?: number; base?: PeriodicBaseData } = {}) {
  const store = createFakeReportStore({
    idField: 'annual_report_id',
    keyFields: ['club_section_id', 'ecclesiastical_year_id'],
    compoundName: 'club_section_id_ecclesiastical_year_id',
  });
  // Sections 7 and 8 are enrolled (active) in every year.
  const operating = operatingTables({
    enrollments: [7, 8].flatMap((id) =>
      YEARS.map((y) => ({
        club_section_id: id,
        ecclesiastical_year_id: y.year_id,
        status: 'active',
      })),
    ),
  });
  const prisma: any = {
    annual_reports: store.delegate,
    clubs: {
      findUnique: jest.fn().mockResolvedValue({ club_id: 10, active: true }),
      findFirst: jest.fn().mockResolvedValue({ club_id: 10 }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    club_sections: {
      findUnique: jest.fn().mockResolvedValue({
        club_section_id: 7,
        active: true,
        main_club_id: 10,
      }),
      findMany: jest.fn().mockResolvedValue([
        {
          club_section_id: 7,
          active: true,
          created_at: utc('2020-01-01'),
          club_types: { name: 'Conquistadores' },
          clubs: { name: 'A' },
        },
        {
          club_section_id: 8,
          active: true,
          created_at: utc('2020-01-01'),
          club_types: { name: 'Aventureros' },
          clubs: { name: 'A' },
        },
      ]),
    },
    ecclesiastical_years: {
      findUnique: jest.fn(
        async ({ where }: any) =>
          YEARS.find((y) => y.year_id === where.year_id) ?? null,
      ),
      findFirst: jest.fn(
        async ({ where }: any) =>
          where.start_date?.lte ? YEARS[2] : YEARS[1] /* previous of current */,
      ),
      findMany: jest.fn(async ({ where }: any) =>
        YEARS.filter(
          (y) =>
            (!where.start_date.gte || y.start_date >= where.start_date.gte) &&
            (!where.start_date.lte || y.start_date <= where.start_date.lte) &&
            (!where.end_date.lt || y.end_date < where.end_date.lt) &&
            (!where.end_date.gte || y.end_date >= where.end_date.gte),
        ),
      ),
    },
    club_enrollments: operating.club_enrollments,
    monthly_reports: operating.monthly_reports,
  };
  const data: any = {
    compute: jest.fn().mockResolvedValue(opts.base ?? baseData()),
    countReportedMonths: jest.fn().mockResolvedValue(6),
    getSection: jest.fn(async (id: number) => ({
      club_section_id: id,
      club_id: 10,
      club_type_id: id,
      name: `T${id}`,
      active: true,
      created_at: null,
    })),
    getFreezeGraceDays: jest.fn().mockResolvedValue(opts.grace ?? 15),
  };
  const service = new AnnualReportsService(prisma, {} as any, undefined, data);
  return { service, store, prisma, data, operating: operating.tables };
}

const at = (iso: string) => jest.useFakeTimers({ now: new Date(iso) });
afterEach(() => jest.useRealTimers());

describe('AnnualReportsService.computeData', () => {
  it('computes over the ecclesiastical year months, not the calendar year', async () => {
    const { service, data } = build();

    await service.computeData(7, 3);

    const period = data.compute.mock.calls[0][1];
    expect(period.months).toHaveLength(12);
    expect(period.months[0]).toEqual({ year: 2025, month: 10 });
    expect(period.months[11]).toEqual({ year: 2026, month: 9 });
    expect(period.endExclusiveDate).toEqual(utc('2026-10-01'));
  });

  it('keeps the structure and renders both the net and the cumulative balance', async () => {
    const { service } = build();

    const computed = await service.computeData(7, 3);

    expect(computed).toMatchObject({
      ecclesiastical_year_id: 3,
      year_label: '2025–2026',
      member_count: 5,
      months_reported: 6,
      directiva: [
        { role: 'director', user_id: 'u1', name: 'Ana', gender: 'F' },
      ],
      honors: { started: 4, completed: 3 },
      activities: { total: 9, items: baseData().activities },
      staff: { counselors: 2, instructors: 1 },
      finances: {
        income: 1699,
        expenses: 170,
        balance: 1529,
        total_balance: 2529,
        transactions: 4,
        months: baseData().financeMonths,
      },
    });
    expect(computed).not.toHaveProperty('ranking_percentile');
  });

  it('lists the top achievers by validated honors', async () => {
    const { service } = build();

    const { top_achievers } = await service.computeData(7, 3);

    expect(top_achievers).toEqual([
      { user_id: 'u1', name: 'Ana P', honors_count: 2 },
      { user_id: 'u2', name: 'Beto P', honors_count: 1 },
    ]);
  });

  it('maps the monthly data: sums, latest and null without submitted months', async () => {
    const withData = aggregateMonthlyData([
      {
        year: 2025,
        month: 11,
        manual_data: {
          planning_meetings: 2,
          parent_meetings: 1,
          youth_council_attendance: 0,
          church_board_attendance: 0,
          soul_target: 3,
          baptized_this_month: 2,
          total_baptized: 8,
          club_participation_description: null,
          community_service_description: 'Visita',
          certificates_delivered: false,
        },
      },
      {
        year: 2026,
        month: 2,
        manual_data: {
          planning_meetings: 1,
          parent_meetings: 1,
          youth_council_attendance: 0,
          church_board_attendance: 0,
          soul_target: 6,
          baptized_this_month: 1,
          total_baptized: 11,
          club_participation_description: null,
          community_service_description: null,
          certificates_delivered: false,
        },
      },
    ]);
    const a = await build({
      base: baseData({ monthly: withData }),
    }).service.computeData(7, 3);

    expect(a.monthly_data).toEqual({
      months_submitted: 2,
      months_covered: [
        { year: 2025, month: 11 },
        { year: 2026, month: 2 },
      ],
      planning_meetings: 3,
      parent_meetings: 2,
      baptized_this_year: 3,
      total_baptized: 11,
      annual_achievements_description: null,
      community_service_description: [
        { year: 2025, month: 11, text: 'Visita' },
      ],
      all_investitures_completed: null,
      camporees_attended: 2,
    });
    expect(a.missionary.baptized_total).toBe(3);

    const empty = await build().service.computeData(7, 3);
    expect(empty.monthly_data).toMatchObject({
      months_submitted: 0,
      planning_meetings: null,
      parent_meetings: null,
      baptized_this_year: null,
      total_baptized: null,
      community_service_description: null,
    });
    expect(empty.missionary.baptized_total).toBeNull();
  });

  it('404s for an unknown ecclesiastical year', async () => {
    await expect(build().service.computeData(7, 99)).rejects.toMatchObject({
      code: ErrorCode.ANNUAL_REPORT_YEAR_NOT_FOUND,
    });
  });
});

describe('AnnualReportsService lifecycle', () => {
  it('getReport never writes, not even for a draft (H9)', async () => {
    const { service, store, data } = build();
    await service.getOrCreateDraft(7, 3);

    await service.getReport(1);

    expect(data.compute).not.toHaveBeenCalled();
    expect(store.delegate.updateMany).not.toHaveBeenCalled();
  });

  it('computedDataForPdf computes a never-computed draft in memory, without storing it', async () => {
    const { service, store } = build();
    await service.getOrCreateDraft(7, 3);

    const live = await service.computedDataForPdf(1);

    expect(live).toMatchObject({ ecclesiastical_year_id: 3 });
    expect(store.rows[0].computed_data).toBeNull();
    expect(store.delegate.updateMany).not.toHaveBeenCalled();
  });

  it('refreshDraft recomputes a draft, conditionally on still being a draft', async () => {
    const { service, store } = build();
    await service.getOrCreateDraft(7, 3);

    await service.refreshDraft(1);

    expect(store.delegate.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { annual_report_id: 1, status: 'draft' },
      }),
    );
    expect(store.rows[0].computed_data).toMatchObject({
      ecclesiastical_year_id: 3,
    });
  });

  it('freeze finalizes with no finalizer, only once, only from draft', async () => {
    const { service, store, data } = build();
    await service.getOrCreateDraft(7, 2);

    await expect(service.freezeReport(1)).resolves.toBe(true);
    expect(store.rows[0]).toMatchObject({
      status: 'finalized',
      finalized_by: null,
    });
    data.compute.mockClear();
    await expect(service.freezeReport(1)).resolves.toBe(false);
    expect(data.compute).not.toHaveBeenCalled();
  });

  it('a concurrent freeze is not overwritten by a stale refresh', async () => {
    const { service, store, data } = build();
    await service.getOrCreateDraft(7, 3);
    data.compute.mockImplementationOnce(async () => {
      Object.assign(store.rows[0], {
        status: 'finalized',
        computed_data: { frozen: true },
      });
      return baseData();
    });

    await service.refreshDraft(1);

    expect(store.rows[0].computed_data).toEqual({ frozen: true });
  });

  it('regenerate recomputes a finalized report and keeps it finalized', async () => {
    const { service, store } = build();
    store.rows.push({
      annual_report_id: 1,
      club_id: 10,
      club_section_id: 7,
      ecclesiastical_year_id: 2,
      status: 'finalized',
      finalized_by: null,
      computed_data: { old: true },
    });

    await service.regenerate(1, 'admin-1');

    expect(store.rows[0].status).toBe('finalized');
    expect(store.rows[0].computed_data).toMatchObject({
      ecclesiastical_year_id: 2,
    });
    expect(store.rows[0].recalculated_by).toBe('admin-1');
    expect(store.rows[0].recalculated_at).toBeInstanceOf(Date);
  });

  describe('generateOnDemand', () => {
    it('live draft while the year is open', async () => {
      at('2026-03-01T12:00:00Z');
      const report = await build().service.generateOnDemand(7, 3);
      expect(report.status).toBe('draft');
    });

    it('draft inside the grace window after the year ended', async () => {
      at('2026-10-10T12:00:00Z');
      const report = await build({ grace: 15 }).service.generateOnDemand(7, 3);
      expect(report.status).toBe('draft');
    });

    it('created frozen once past grace', async () => {
      at('2026-10-20T12:00:00Z');
      const report = await build({ grace: 15 }).service.generateOnDemand(7, 3);
      expect(report.status).toBe('finalized');
      expect(report.finalized_by).toBeNull();
    });

    it('rejects a year that has not started', async () => {
      at('2025-09-01T12:00:00Z');
      await expect(
        build().service.generateOnDemand(7, 3),
      ).rejects.toMatchObject({
        code: ErrorCode.REPORT_PERIOD_IN_FUTURE,
      });
    });
  });
});

describe('AnnualReportsService.freezeDueReports (daily catch-up)', () => {
  it('freezes the ecclesiastical year (Oct-Sep) once past grace, one report per section', async () => {
    const { service, store } = build();

    // 2025-10-20: year 2 ended 2025-09-30 (20 days ago > 15).
    const result = await service.freezeDueReports(
      15,
      new Date('2025-10-20T12:00:00Z'),
    );

    const frozen = store.rows
      .filter((r) => r.status === 'finalized')
      .map((r) => `${r.club_section_id}:${r.ecclesiastical_year_id}`)
      .sort();
    expect(frozen).toEqual(['7:2', '8:2']);
    expect(result).toEqual({
      success: 2,
      skipped: 0,
      errors: 0,
      refreshed: 0,
    });
  });

  it('does not freeze inside the grace window', async () => {
    const { service, store } = build();

    await service.freezeDueReports(15, new Date('2025-10-10T12:00:00Z'));

    expect(store.rows).toHaveLength(0);
  });

  it('a calendar-year end (Dec 31) is irrelevant: nothing freezes in January', async () => {
    const { service, store } = build();

    await service.freezeDueReports(15, new Date('2026-01-20T12:00:00Z'));

    expect(store.rows.some((r) => r.ecclesiastical_year_id === 3)).toBe(false);
  });

  it('catches up every past year lacking a finalized report, within the history bound', async () => {
    const { service, store } = build();
    // Today is after year 3 ended; lower bound is the start of the previous year (2).
    // findFirst: current=YEARS[2] (lte), previous=YEARS[1] -> bound 2024-10-01.
    await service.freezeDueReports(15, new Date('2026-11-01T12:00:00Z'));

    const years = [
      ...new Set(store.rows.map((r) => r.ecclesiastical_year_id)),
    ].sort();
    expect(years).toEqual([2, 3]); // year 1 is older than the previous year: not regenerated
  });

  it('is idempotent and never recomputes a finalized year', async () => {
    const { service, store, data } = build();
    const now = new Date('2026-11-01T12:00:00Z');
    await service.freezeDueReports(15, now);
    const snapshot = JSON.stringify(store.rows);
    data.compute.mockClear();

    const second = await service.freezeDueReports(15, now);

    expect(second.success).toBe(0);
    expect(data.compute).not.toHaveBeenCalled();
    expect(JSON.stringify(store.rows)).toBe(snapshot);
  });

  it('keeps going when one section fails', async () => {
    const { service, data } = build();
    data.compute.mockImplementation(async (sectionId: number) => {
      if (sectionId === 7) throw new Error('boom');
      return baseData();
    });

    const result = await service.freezeDueReports(
      15,
      new Date('2025-10-20T12:00:00Z'),
    );

    expect(result).toEqual({
      success: 1,
      skipped: 0,
      errors: 1,
      refreshed: 0,
    });
  });

  it('recomputes the drafts of a year still in progress every night', async () => {
    const { service, store, prisma } = build();
    await service.getOrCreateDraft(7, 3);

    const result = await service.freezeDueReports(
      15,
      new Date('2026-03-01T12:00:00Z'),
    );

    expect(result.refreshed).toBe(1);
    expect(store.rows[0].status).toBe('draft');
    expect(store.rows[0].computed_data).toMatchObject({
      ecclesiastical_year_id: 3,
    });
    expect(prisma.annual_reports.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: 'draft',
          ecclesiastical_year: {
            end_date: { gte: new Date('2026-02-14T00:00:00Z') },
          },
        },
      }),
    );
  });
});

describe('AnnualReportsService one report per section', () => {
  it('derives club_id from the section and keys the row by section + year', async () => {
    const { service, store } = build();

    await service.getOrCreateDraft(7, 3);

    expect(store.delegate.findUnique).toHaveBeenCalledWith({
      where: {
        club_section_id_ecclesiastical_year_id: {
          club_section_id: 7,
          ecclesiastical_year_id: 3,
        },
      },
    });
    expect(store.delegate.create).toHaveBeenCalledWith({
      data: {
        club_id: 10,
        club_section_id: 7,
        ecclesiastical_year_id: 3,
        status: 'draft',
      },
    });
  });

  it('two sections of one club each get their own annual report', async () => {
    const { service, store } = build();

    const a = await service.getOrCreateDraft(7, 3);
    const b = await service.getOrCreateDraft(8, 3);

    expect(a.annual_report_id).not.toBe(b.annual_report_id);
    expect(store.rows.map((r) => r.club_id)).toEqual([10, 10]);
    await expect(service.getOrCreateDraft(7, 3)).resolves.toMatchObject({
      annual_report_id: a.annual_report_id,
    });
    expect(store.rows).toHaveLength(2);
  });

  it('the per-section unique key rejects a duplicate (P2002)', async () => {
    const { store } = build();
    const data = {
      club_id: 10,
      club_section_id: 7,
      ecclesiastical_year_id: 3,
    };
    await store.delegate.create({ data });

    await expect(store.delegate.create({ data })).rejects.toMatchObject({
      code: 'P2002',
    });
  });

  it('carries the section, months_applicable and the opening balance', async () => {
    const { service } = build();

    const computed = await service.computeData(7, 3);

    expect(computed.section).toEqual({
      club_section_id: 7,
      club_type_id: 2,
      name: 'Conquistadores',
    });
    expect(computed.months_applicable).toEqual([
      { year: 2025, month: 10 },
      { year: 2025, month: 11 },
    ]);
    expect(computed.finances.opening_balance).toBe(
      computed.finances.total_balance - computed.finances.balance,
    );
  });

  describe('which sections owe the annual report (cron)', () => {
    // Due on 2025-10-20: year 2 (2024-10 .. 2025-09).
    const run = async (
      opts: {
        section?: Record<string, unknown>;
        /** Enrollment of year 2; null for none. */
        status?: string | null;
        reports?: { year: number; month: number }[];
      } = {},
    ) => {
      const ctx = build();
      ctx.prisma.club_sections.findMany.mockResolvedValue([
        {
          club_section_id: 9,
          active: true,
          created_at: utc('2020-01-01'),
          club_types: { name: 'Guías Mayores' },
          clubs: { name: 'A' },
          ...opts.section,
        },
      ]);
      const status = opts.status === undefined ? 'active' : opts.status;
      if (status !== null) {
        ctx.operating.enrollments.push({
          club_section_id: 9,
          ecclesiastical_year_id: 2,
          status,
        });
      }
      for (const report of opts.reports ?? []) {
        ctx.operating.reports.push({ club_section_id: 9, ...report });
      }
      await ctx.service.freezeDueReports(15, new Date('2025-10-20T12:00:00Z'));
      return ctx.store.rows.map((r) => r.club_section_id);
    };

    it('an active enrollment of the year gets its report', async () => {
      expect(await run()).toEqual([9]);
    });

    it('a closed enrollment gets it too', async () => {
      expect(await run({ status: 'closed' })).toEqual([9]);
    });

    it('a section without an enrollment of the year owes nothing', async () => {
      expect(await run({ status: null })).toEqual([]);
    });

    it('a pending enrollment owes the year only with a monthly report in it', async () => {
      expect(await run({ status: 'pending_validation' })).toEqual([]);
      expect(
        await run({
          status: 'pending_validation',
          reports: [{ year: 2025, month: 3 }],
        }),
      ).toEqual([9]);
    });

    it('a section created after the year ended owes nothing', async () => {
      expect(await run({ section: { created_at: utc('2025-10-05') } })).toEqual(
        [],
      );
    });

    it('a disabled section with an active enrollment owes like the delivery screen', async () => {
      expect(await run({ section: { active: false } })).toEqual([9]);
    });
  });
});

describe('AnnualReportsService division scope', () => {
  const profile = (roles: string[], scope: Record<string, unknown> = {}) =>
    ({
      authorization: {
        grants: {
          global_roles: roles.map((role_name) => ({
            role_name,
            permissions: ['reports:read'],
            scope: {},
          })),
          club_assignments: [],
        },
        active_assignment: { assignment_id: null },
        effective: { scope: { global: scope } },
      },
    }) as any;

  const DIVISION = { division: { id: 5, name: 'DIA' } };

  function setup(resolved: any) {
    const prisma: any = {
      annual_reports: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      clubs: {
        findUnique: jest.fn().mockResolvedValue({ club_id: 10, active: true }),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      club_sections: {
        findUnique: jest.fn().mockResolvedValue({
          club_section_id: 7,
          active: true,
          main_club_id: 10,
        }),
      },
    };
    const auth: any = {
      resolveUserAuthorization: jest.fn().mockResolvedValue(resolved),
    };
    const service = new AnnualReportsService(
      prisma,
      auth,
      undefined,
      {} as any,
    );
    return { service, prisma };
  }

  it('list: a division actor is cut to its division and filters only narrow', async () => {
    const { service, prisma } = setup(profile(['director-dia'], DIVISION));

    await service.listForAdmin('dia-user', {
      divisionId: 99,
      unionId: 20,
      localFieldId: 7,
    });

    expect(prisma.annual_reports.count).toHaveBeenCalledWith({
      where: {
        club: {
          local_field_id: 7,
          local_fields: { union_id: 20, unions: { division_id: 5 } },
        },
      },
    });
  });

  it('list: another division in the filter never widens the scope', async () => {
    const { service, prisma } = setup(profile(['assistant-dia'], DIVISION));

    await service.listForAdmin('dia-user', { divisionId: 99 });

    expect(prisma.annual_reports.count).toHaveBeenCalledWith({
      where: { club: { local_fields: { unions: { division_id: 5 } } } },
    });
  });

  it('list: a division actor without a derivable division is ADMIN_USER_SCOPE_MISSING', async () => {
    const { service, prisma } = setup(profile(['director-dia']));

    await expect(service.listForAdmin('dia-user', {})).rejects.toMatchObject({
      code: ErrorCode.ADMIN_USER_SCOPE_MISSING,
    });
    expect(prisma.annual_reports.count).not.toHaveBeenCalled();
  });

  it('list: super-admin stays global', async () => {
    const { service, prisma } = setup(profile(['super-admin'], DIVISION));

    await service.listForAdmin('admin-user', {});

    expect(prisma.annual_reports.count).toHaveBeenCalledWith({ where: {} });
  });

  it('list: a union actor stays on its own union (unchanged)', async () => {
    const { service, prisma } = setup(
      profile(['director-union'], { union: { id: 20, name: 'U' } }),
    );

    await service.listForAdmin('union-user', { unionId: 99 });

    expect(prisma.annual_reports.count).toHaveBeenCalledWith({
      where: { club: { local_fields: { union_id: 20 } } },
    });
  });

  it('by id: the lookup is cut to the division and a report outside it is 404', async () => {
    const { service, prisma } = setup(profile(['director-dia'], DIVISION));

    await expect(
      service.assertReportVisibleToActor('dia-user', 77),
    ).rejects.toMatchObject({ code: ErrorCode.ANNUAL_REPORT_NOT_FOUND });

    expect(prisma.annual_reports.findFirst).toHaveBeenCalledWith({
      where: {
        annual_report_id: 77,
        club: { local_fields: { unions: { division_id: 5 } } },
      },
      select: { annual_report_id: true },
    });
  });

  it('by id: a report inside the division is allowed', async () => {
    const { service, prisma } = setup(profile(['director-dia'], DIVISION));
    prisma.annual_reports.findFirst.mockResolvedValue({ annual_report_id: 77 });

    await expect(
      service.assertReportVisibleToActor('dia-user', 77),
    ).resolves.toBeUndefined();
  });

  it('by id: platform admins are not cut (unchanged)', async () => {
    const { service, prisma } = setup(profile(['super-admin']));
    prisma.annual_reports.findFirst.mockResolvedValue({ annual_report_id: 77 });

    await service.assertReportVisibleToActor('admin-user', 77);

    expect(prisma.annual_reports.findFirst).toHaveBeenCalledWith({
      where: { annual_report_id: 77 },
      select: { annual_report_id: true },
    });
  });

  it('generate: a section whose club is outside the division is 403 GUARD_PERMISSION_DENIED', async () => {
    const { service, prisma } = setup(profile(['director-dia'], DIVISION));

    await expect(
      service.assertSectionVisibleToActor('dia-user', 7),
    ).rejects.toMatchObject({ code: ErrorCode.GUARD_PERMISSION_DENIED });

    expect(prisma.clubs.findFirst).toHaveBeenCalledWith({
      where: {
        club_id: 10,
        local_fields: { unions: { division_id: 5 } },
      },
      select: { club_id: true },
    });
  });

  it('generate: a section inside the division is allowed', async () => {
    const { service, prisma } = setup(profile(['director-dia'], DIVISION));
    prisma.clubs.findFirst.mockResolvedValue({ club_id: 10 });

    await expect(
      service.assertSectionVisibleToActor('dia-user', 7),
    ).resolves.toBeUndefined();
  });

  it('generate: platform admins skip the territory lookup (unchanged)', async () => {
    const { service, prisma } = setup(profile(['super-admin']));

    await service.assertSectionVisibleToActor('admin-user', 7);

    expect(prisma.clubs.findFirst).not.toHaveBeenCalled();
  });
});

describe('AnnualReportsService club-role visibility (own sections only)', () => {
  const clubProfile = (sections: number[], extraRoles: string[] = []) =>
    ({
      authorization: {
        grants: {
          global_roles: extraRoles.map((role_name) => ({
            role_name,
            permissions: [],
            scope: {},
          })),
          club_assignments: sections.map((club_section_id, i) => ({
            assignment_id: `a${i}`,
            role_name: 'director',
            operational: true,
            section: { club_section_id },
          })),
        },
        active_assignment: { assignment_id: sections.length ? 'a0' : null },
        effective: { permissions: ['reports:read'], scope: { global: {} } },
      },
    }) as any;

  function setup(resolved: any) {
    const prisma: any = {
      annual_reports: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      clubs: {
        findUnique: jest.fn().mockResolvedValue({ club_id: 10 }),
        findFirst: jest.fn().mockResolvedValue({ club_id: 10 }),
      },
    };
    const auth: any = {
      resolveUserAuthorization: jest.fn().mockResolvedValue(resolved),
    };
    const service = new AnnualReportsService(
      prisma,
      auth,
      undefined,
      {} as any,
    );
    return { service, prisma };
  }

  it('admin list is filtered to the sections where the actor holds an assignment', async () => {
    const { service, prisma } = setup(clubProfile([7, 9]));

    await service.listForAdmin('club-user', {});

    expect(prisma.annual_reports.count.mock.calls[0][0].where).toEqual({
      club_section_id: { in: [7, 9] },
      club: { club_sections: { some: { club_section_id: { in: [7, 9] } } } },
    });
  });

  it('admin list narrows by clubSectionId and exposes club_section.club_type', async () => {
    const { service, prisma } = setup(clubProfile([7, 9]));
    prisma.annual_reports.findMany.mockResolvedValue([
      {
        annual_report_id: 1,
        club_section: { club_section_id: 9, club_types: { name: 'Guías' } },
      },
    ]);

    const { items } = await service.listForAdmin('club-user', {
      clubSectionId: 9,
    });

    expect(prisma.annual_reports.count.mock.calls[0][0].where).toMatchObject({
      club_section_id: 9,
    });
    expect(items[0].club_section).toEqual({
      club_section_id: 9,
      club_type: { name: 'Guías' },
    });
  });

  it('detail of another section of the same club is 404', async () => {
    const { service, prisma } = setup(clubProfile([7]));

    await expect(
      service.assertReportVisibleToActor('club-user', 55),
    ).rejects.toMatchObject({ code: ErrorCode.ANNUAL_REPORT_NOT_FOUND });
    expect(
      prisma.annual_reports.findFirst.mock.calls[0][0].where,
    ).toMatchObject({ annual_report_id: 55, club_section_id: { in: [7] } });
  });

  it('club routes: a club role is limited, a territorial role and the pastor are not', async () => {
    await expect(
      setup(clubProfile([7, 9])).service.assertPeriodicReportsAccess('u'),
    ).resolves.toEqual([7, 9]);
    await expect(
      setup(
        clubProfile([7], ['director-lf']),
      ).service.assertPeriodicReportsAccess('u'),
    ).resolves.toBeUndefined();
    await expect(
      setup(clubProfile([], ['pastor'])).service.assertPeriodicReportsAccess(
        'u',
        { pastorDistrictGrant: true },
      ),
    ).resolves.toBeUndefined();
  });

  it('club routes: coordinators stay denied', async () => {
    await expect(
      setup(
        clubProfile([], ['coordinator']),
      ).service.assertPeriodicReportsAccess('u'),
    ).rejects.toMatchObject({ code: ErrorCode.PERIODIC_REPORTS_FORBIDDEN });
  });

  it('club list: one row per section, narrowed by the limit and sectionId', async () => {
    const { service, prisma } = setup(clubProfile([7, 9]));

    await service.listForClub(10, { sectionId: 7, sectionLimit: [7, 9] });
    await service.listForClub(10, { sectionLimit: [7] });
    await service.listForClub(10, {});

    const wheres = prisma.annual_reports.findMany.mock.calls.map(
      ([args]: any[]) => args.where,
    );
    expect(wheres).toEqual([
      { club_id: 10, club_section_id: 7 },
      { club_id: 10, club_section_id: { in: [7] } },
      { club_id: 10 },
    ]);
  });

  it('club detail of another section is 404', async () => {
    const { service, prisma } = setup(clubProfile([7]));

    await expect(
      service.assertReportBelongsToClub(10, 55, [7]),
    ).rejects.toMatchObject({ code: ErrorCode.ANNUAL_REPORT_NOT_FOUND });
    expect(prisma.annual_reports.findFirst).toHaveBeenCalledWith({
      where: {
        annual_report_id: 55,
        club_id: 10,
        club_section_id: { in: [7] },
      },
      select: { annual_report_id: true },
    });
  });
});
