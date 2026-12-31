import { QuarterlyReportsService } from './quarterly-reports.service';
import { ErrorCode } from '../common/errors/error-codes';
import { createFakeReportStore } from '../reports/fake-report-store.testing';
import type { PeriodicBaseData } from '../reports/periodic-report-data.service';
import { aggregateMonthlyData } from '../reports/periodic-monthly-data';
import { operatingTables } from '../reports/operating-sections.testing';

const baseData = (over: Partial<PeriodicBaseData> = {}): PeriodicBaseData => ({
  section: { club_section_id: 7, club_type_id: 2, name: 'Conquistadores' },
  monthsApplicable: [
    { year: 2026, month: 4 },
    { year: 2026, month: 5 },
    { year: 2026, month: 6 },
  ],
  openingBalance: 3700,
  sectionIds: [7],
  memberCount: 3,
  directiva: [{ role: 'director', user_id: 'u1', name: 'Ana', gender: 'F' }],
  honors: [
    {
      user_id: 'u1',
      validate: true,
      users: { user_id: 'u1', name: 'Ana', paternal_last_name: 'P' },
    },
    {
      user_id: 'u2',
      validate: false,
      users: { user_id: 'u2', name: 'Beto', paternal_last_name: 'Q' },
    },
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
    income: 900,
    expenses: 400,
    net: 500,
    movements: 6,
    balance: 4200,
  },
  monthly: aggregateMonthlyData([]),
  camporeesAttended: 1,
  ...over,
});

const utcDay = (iso: string) => new Date(`${iso}T00:00:00Z`);

/**
 * Ecclesiastical years by id. Ids 2025 and 2026 are calendar years (their
 * quarters are the calendar ones); 2526 runs October to September.
 */
const YEARS: Record<
  number,
  { year_id: number; start_date: Date; end_date: Date }
> = {
  2025: {
    year_id: 2025,
    start_date: utcDay('2025-01-01'),
    end_date: utcDay('2025-12-31'),
  },
  2026: {
    year_id: 2026,
    start_date: utcDay('2026-01-01'),
    end_date: utcDay('2026-12-31'),
  },
  2526: {
    year_id: 2526,
    start_date: utcDay('2025-10-01'),
    end_date: utcDay('2026-09-30'),
  },
};

function build(opts: { grace?: number; base?: PeriodicBaseData } = {}) {
  const store = createFakeReportStore({
    idField: 'quarterly_report_id',
    keyFields: ['club_section_id', 'ecclesiastical_year_id', 'quarter'],
    compoundName: 'club_section_id_ecclesiastical_year_id_quarter',
  });
  const operating = operatingTables();
  const prisma: any = {
    quarterly_reports: store.delegate,
    club_enrollments: operating.club_enrollments,
    monthly_reports: operating.monthly_reports,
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
      findMany: jest.fn().mockResolvedValue([]),
    },
    ecclesiastical_years: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn(
        async ({ where }: any) => YEARS[where.year_id as number] ?? null,
      ),
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  const auth: any = { resolveUserAuthorization: jest.fn() };
  const data: any = {
    compute: jest.fn().mockResolvedValue(opts.base ?? baseData()),
    getSection: jest.fn().mockResolvedValue({
      club_section_id: 7,
      club_id: 10,
      club_type_id: 2,
      name: 'Conquistadores',
      active: true,
      created_at: new Date('2020-01-01T00:00:00Z'),
    }),
    getFreezeGraceDays: jest.fn().mockResolvedValue(opts.grace ?? 15),
  };
  const service = new QuarterlyReportsService(prisma, auth, undefined, data);
  return { service, store, prisma, auth, data, operating: operating.tables };
}

const at = (iso: string) => jest.useFakeTimers({ now: new Date(iso) });

afterEach(() => jest.useRealTimers());

describe('QuarterlyReportsService.computeData', () => {
  it('maps the submitted monthly data onto the old manual fields', async () => {
    const monthly = aggregateMonthlyData([
      {
        year: 2026,
        month: 4,
        manual_data: {
          planning_meetings: 2,
          parent_meetings: 1,
          youth_council_attendance: 3,
          church_board_attendance: 4,
          soul_target: 5,
          baptized_this_month: 1,
          total_baptized: 10,
          club_participation_description: 'Feria',
          community_service_description: null,
          certificates_delivered: false,
        },
      },
      {
        year: 2026,
        month: 6,
        manual_data: {
          planning_meetings: 3,
          parent_meetings: 0,
          youth_council_attendance: 1,
          church_board_attendance: 2,
          soul_target: 8,
          baptized_this_month: 2,
          total_baptized: 12,
          club_participation_description: null,
          community_service_description: 'Limpieza',
          certificates_delivered: true,
        },
      },
    ]);
    const { service } = build({ base: baseData({ monthly }) });

    const data = await service.computeData(7, 2026, 2);

    expect(data.monthly_data).toEqual({
      months_submitted: 2,
      months_covered: [
        { year: 2026, month: 4 },
        { year: 2026, month: 6 },
      ],
      planning_meetings: 5,
      parent_meetings: 1,
      youth_council_attendance: 4,
      church_board_attendance: 6,
      soul_target: 8,
      baptized_this_quarter: 3,
      club_participation_description: [{ year: 2026, month: 4, text: 'Feria' }],
      community_service_description: [
        { year: 2026, month: 6, text: 'Limpieza' },
      ],
      certificates_delivered: true,
      camporees_attended: 1,
    });
    expect(data.missionary.baptized_this_quarter).toBe(3);
  });

  it('every monthly figure is null (not 0) when no monthly report was submitted', async () => {
    const { service } = build();

    const { monthly_data, missionary } = await service.computeData(7, 2026, 2);

    expect(monthly_data.months_submitted).toBe(0);
    expect(monthly_data.months_covered).toEqual([]);
    for (const key of [
      'planning_meetings',
      'parent_meetings',
      'youth_council_attendance',
      'church_board_attendance',
      'soul_target',
      'baptized_this_quarter',
      'club_participation_description',
      'community_service_description',
      'certificates_delivered',
    ] as const) {
      expect(monthly_data[key]).toBeNull();
    }
    expect(missionary.baptized_this_quarter).toBeNull();
  });

  it('keeps the structure: members, board, honors, activities and both balances', async () => {
    const { service, data } = build();

    const computed = await service.computeData(7, 2026, 2);

    expect(computed).toMatchObject({
      quarter_label: 'T2 2026 · abr – jun',
      months_in_quarter: [4, 5, 6],
      member_count: 3,
      directiva: [
        { role: 'director', user_id: 'u1', name: 'Ana', gender: 'F' },
      ],
      honors: { started: 2, completed: 1 },
      activities: { total: 4, items: baseData().activities },
      staff: { counselors: 2, instructors: 1 },
      finances: {
        opening_balance: 3700,
        income: 900,
        expenses: 400,
        balance: 500,
        total_balance: 4200,
        transactions: 6,
        months: baseData().financeMonths,
      },
      section: { club_section_id: 7, club_type_id: 2, name: 'Conquistadores' },
      months_applicable: [
        { year: 2026, month: 4 },
        { year: 2026, month: 5 },
        { year: 2026, month: 6 },
      ],
    });
    expect(computed).not.toHaveProperty('ranking_percentile');
    expect(data.compute.mock.calls[0][1]).toMatchObject({
      startDate: new Date('2026-04-01T00:00:00Z'),
      endExclusiveDate: new Date('2026-07-01T00:00:00Z'),
    });
  });

  it('carries the months that apply to a section created mid-quarter', async () => {
    const { service } = build({
      base: baseData({ monthsApplicable: [{ year: 2026, month: 6 }] }),
    });

    const data = await service.computeData(7, 2026, 2);

    expect(data.months_in_quarter).toEqual([4, 5, 6]);
    expect(data.months_applicable).toEqual([{ year: 2026, month: 6 }]);
  });

  it('opening balance is the closing balance minus the quarter net', async () => {
    const { service } = build({
      base: baseData({
        openingBalance: 4200 - 500,
        finance: {
          income: 900,
          expenses: 400,
          net: 500,
          movements: 6,
          balance: 4200,
        },
      }),
    });

    const { finances } = await service.computeData(7, 2026, 2);

    expect(finances.opening_balance).toBe(
      finances.total_balance - finances.balance,
    );
  });

  it('rejects an invalid quarter or an unknown ecclesiastical year', async () => {
    const { service } = build();
    await expect(service.computeData(7, 2026, 5)).rejects.toMatchObject({
      code: ErrorCode.QUARTERLY_REPORT_INVALID_QUARTER,
    });
    await expect(service.computeData(7, 1999, 1)).rejects.toMatchObject({
      code: ErrorCode.ANNUAL_REPORT_YEAR_NOT_FOUND,
    });
  });

  it('counts the quarter from the start of an Oct-Sep year and labels it', async () => {
    const { service, data } = build();

    const computed = await service.computeData(7, 2526, 2);

    const period = data.compute.mock.calls[0][1];
    expect(period.months).toEqual([
      { year: 2026, month: 1 },
      { year: 2026, month: 2 },
      { year: 2026, month: 3 },
    ]);
    expect(computed).toMatchObject({
      year: 2026,
      ecclesiastical_year_id: 2526,
      quarter: 2,
      quarter_label: 'T2 2025–2026 · ene – mar',
      months_in_quarter: [1, 2, 3],
    });
  });

  it('a Jan-Dec year keeps the calendar quarters', async () => {
    const { service, data } = build();

    const computed = await service.computeData(7, 2026, 4);

    expect(data.compute.mock.calls[0][1].startDate).toEqual(
      utcDay('2026-10-01'),
    );
    expect(computed.quarter_label).toBe('T4 2026 · oct – dic');
  });
});

describe('QuarterlyReportsService.getOrCreateDraft (one report per section)', () => {
  it('derives club_id from the section when it creates the row', async () => {
    const { service, store } = build();

    await service.getOrCreateDraft(7, 2026, 2);

    expect(store.delegate.create).toHaveBeenCalledWith({
      data: {
        club_id: 10,
        club_section_id: 7,
        ecclesiastical_year_id: 2026,
        year: 2026,
        quarter: 2,
        status: 'draft',
      },
    });
  });

  it('stores the calendar year of the first month for a quarter that crosses years', async () => {
    const { service, store } = build();

    await service.getOrCreateDraft(7, 2526, 1);
    await service.getOrCreateDraft(7, 2526, 2);

    expect(store.rows.map((r) => [r.ecclesiastical_year_id, r.year])).toEqual([
      [2526, 2025],
      [2526, 2026],
    ]);
  });

  it('looks the row up by the per-section unique key', async () => {
    const { service, store } = build();

    await service.getOrCreateDraft(7, 2026, 2);

    expect(store.delegate.findUnique).toHaveBeenCalledWith({
      where: {
        club_section_id_ecclesiastical_year_id_quarter: {
          club_section_id: 7,
          ecclesiastical_year_id: 2026,
          quarter: 2,
        },
      },
    });
  });

  it('two sections of the SAME club get their own report for the same quarter', async () => {
    const { service, store, data } = build();
    data.getSection.mockImplementation(async (id: number) => ({
      club_section_id: id,
      club_id: 10,
      club_type_id: id,
      name: `T${id}`,
      active: true,
      created_at: null,
    }));

    const a = await service.getOrCreateDraft(7, 2026, 2);
    const b = await service.getOrCreateDraft(8, 2026, 2);
    const again = await service.getOrCreateDraft(7, 2026, 2);

    expect(a.quarterly_report_id).not.toBe(b.quarterly_report_id);
    expect(again.quarterly_report_id).toBe(a.quarterly_report_id);
    expect(store.rows).toHaveLength(2);
    expect(store.rows.map((r) => r.club_id)).toEqual([10, 10]);
  });

  it('the per-section unique key rejects a duplicate row (P2002)', async () => {
    const { store } = build();
    await store.delegate.create({
      data: {
        club_id: 10,
        club_section_id: 7,
        ecclesiastical_year_id: 2026,
        quarter: 2,
      },
    });

    await expect(
      store.delegate.create({
        data: {
          club_id: 10,
          club_section_id: 7,
          ecclesiastical_year_id: 2026,
          quarter: 2,
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('a missing section answers 404 QUARTERLY_REPORT_SECTION_NOT_FOUND', async () => {
    const { service, data } = build();
    data.getSection.mockImplementation(async (_id: number, code: ErrorCode) => {
      throw Object.assign(new Error('nf'), { code });
    });

    await expect(service.getOrCreateDraft(99, 2026, 2)).rejects.toMatchObject({
      code: ErrorCode.QUARTERLY_REPORT_SECTION_NOT_FOUND,
    });
  });
});

describe('QuarterlyReportsService lifecycle', () => {
  describe('refreshDraft / getReport', () => {
    it('getReport never writes, not even for a draft (H9)', async () => {
      const { service, store, data } = build();
      await service.getOrCreateDraft(7, 2026, 2);

      const report = await service.getReport(1);

      expect(report).toMatchObject({ quarterly_report_id: 1, status: 'draft' });
      expect(data.compute).not.toHaveBeenCalled();
      expect(store.delegate.updateMany).not.toHaveBeenCalled();
    });

    it('refreshDraft recomputes a draft and writes only while it is still a draft', async () => {
      const { service, store } = build();
      await service.getOrCreateDraft(7, 2026, 2);

      await service.refreshDraft(1);

      expect(store.delegate.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { quarterly_report_id: 1, status: 'draft' },
        }),
      );
      expect(store.rows[0].computed_data).toMatchObject({ quarter: 2 });
      expect(store.rows[0].status).toBe('draft');
    });

    it('serves a finalized report as stored, without recomputing', async () => {
      const { service, store, data } = build();
      store.rows.push({
        quarterly_report_id: 1,
        club_id: 10,
        club_section_id: 7,
        ecclesiastical_year_id: 2026,
        year: 2026,
        quarter: 1,
        status: 'finalized',
        computed_data: { frozen: true },
      });

      await service.getReport(1);

      expect(data.compute).not.toHaveBeenCalled();
      expect(store.delegate.updateMany).not.toHaveBeenCalled();
      expect(store.rows[0].computed_data).toEqual({ frozen: true });
    });

    it('a concurrent freeze is never overwritten by a stale refresh', async () => {
      const { service, store, data } = build();
      await service.getOrCreateDraft(7, 2026, 2);
      // The freeze lands while the refresh is computing.
      data.compute.mockImplementationOnce(async () => {
        Object.assign(store.rows[0], {
          status: 'finalized',
          computed_data: { frozen: true },
        });
        return baseData();
      });

      await service.refreshDraft(1);

      expect(store.rows[0].computed_data).toEqual({ frozen: true });
      expect(store.rows[0].status).toBe('finalized');
    });

    it('answers 404 for an unknown report', async () => {
      const { service } = build();
      await expect(service.getReport(99)).rejects.toMatchObject({
        code: ErrorCode.QUARTERLY_REPORT_NOT_FOUND,
      });
    });
  });

  describe('freezeReport', () => {
    it('finalizes a draft with no finalizer (automatic)', async () => {
      const { service, store } = build();
      await service.getOrCreateDraft(7, 2026, 1);

      await expect(service.freezeReport(1)).resolves.toBe(true);

      expect(store.rows[0]).toMatchObject({
        status: 'finalized',
        finalized_by: null,
        computed_data: expect.objectContaining({ quarter: 1 }),
      });
      expect(store.rows[0].finalized_at).toBeInstanceOf(Date);
      expect(store.delegate.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { quarterly_report_id: 1, status: 'draft' },
        }),
      );
    });

    it('is idempotent: a second freeze changes nothing', async () => {
      const { service, store, data } = build();
      await service.getOrCreateDraft(7, 2026, 1);
      await service.freezeReport(1);
      const snapshot = { ...store.rows[0] };
      data.compute.mockClear();

      await expect(service.freezeReport(1)).resolves.toBe(false);

      expect(data.compute).not.toHaveBeenCalled();
      expect(store.rows[0]).toEqual(snapshot);
    });

    it('does not report a freeze it lost to a concurrent one', async () => {
      const { service, store, data } = build();
      await service.getOrCreateDraft(7, 2026, 1);
      data.compute.mockImplementationOnce(async () => {
        Object.assign(store.rows[0], { status: 'finalized' });
        return baseData();
      });

      await expect(service.freezeReport(1)).resolves.toBe(false);
    });
  });

  describe('regenerate (support escape hatch)', () => {
    it('recomputes a finalized report and keeps it finalized', async () => {
      const { service, store } = build();
      store.rows.push({
        quarterly_report_id: 1,
        club_id: 10,
        club_section_id: 7,
        ecclesiastical_year_id: 2026,
        year: 2026,
        quarter: 1,
        status: 'finalized',
        finalized_by: null,
        computed_data: { old: true },
      });

      await service.regenerate(1, 'admin-1');

      expect(store.rows[0].status).toBe('finalized');
      expect(store.rows[0].computed_data).toMatchObject({ quarter: 1 });
      expect(store.rows[0].recalculated_by).toBe('admin-1');
      expect(store.rows[0].recalculated_at).toBeInstanceOf(Date);
      expect(store.delegate.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { quarterly_report_id: 1, status: 'finalized' },
        }),
      );
    });

    it('keeps a draft a draft', async () => {
      const { service, store } = build();
      await service.getOrCreateDraft(7, 2026, 2);

      await service.regenerate(1, 'admin-1');

      expect(store.rows[0].status).toBe('draft');
    });

    it('retries once when a draft was frozen while it computed', async () => {
      const { service, store, data } = build();
      await service.getOrCreateDraft(7, 2026, 2);
      data.compute.mockImplementationOnce(async () => {
        Object.assign(store.rows[0], { status: 'finalized' });
        return baseData();
      });

      await service.regenerate(1, 'admin-1');

      expect(store.rows[0].status).toBe('finalized');
      expect(store.rows[0].computed_data).toMatchObject({ quarter: 2 });
    });

    it('404s for an unknown report', async () => {
      const { service } = build();
      await expect(service.regenerate(9, 'admin-1')).rejects.toMatchObject({
        code: ErrorCode.QUARTERLY_REPORT_NOT_FOUND,
      });
    });
  });

  describe('generateOnDemand', () => {
    it('creates the draft and computes it live while the quarter is open', async () => {
      at('2026-05-10T12:00:00Z');
      const { service, store } = build();

      const report = await service.generateOnDemand(7, 2026, 2);

      expect(store.rows).toHaveLength(1);
      expect(report.status).toBe('draft');
      expect(store.rows[0].computed_data).toMatchObject({ quarter: 2 });
    });

    it('stays a draft inside the grace window after the quarter ended', async () => {
      at('2026-07-10T12:00:00Z');
      const { service } = build({ grace: 15 });

      const report = await service.generateOnDemand(7, 2026, 2);

      expect(report.status).toBe('draft');
    });

    it('is created frozen when the quarter is past the grace period', async () => {
      at('2026-07-20T12:00:00Z');
      const { service } = build({ grace: 15 });

      const report = await service.generateOnDemand(7, 2026, 2);

      expect(report.status).toBe('finalized');
      expect(report.finalized_by).toBeNull();
    });

    it('freezes an existing stale draft of a period past grace', async () => {
      at('2026-08-01T12:00:00Z');
      const { service, store } = build();
      await service.getOrCreateDraft(7, 2026, 2);

      const report = await service.generateOnDemand(7, 2026, 2);

      expect(store.rows).toHaveLength(1);
      expect(report.status).toBe('finalized');
    });

    it('returns a finalized report untouched', async () => {
      at('2026-08-01T12:00:00Z');
      const { service, store, data } = build();
      store.rows.push({
        quarterly_report_id: 1,
        club_id: 10,
        club_section_id: 7,
        ecclesiastical_year_id: 2026,
        year: 2026,
        quarter: 2,
        status: 'finalized',
        computed_data: { frozen: true },
      });

      await service.generateOnDemand(7, 2026, 2);

      expect(data.compute).not.toHaveBeenCalled();
      expect(store.rows[0].computed_data).toEqual({ frozen: true });
    });

    it('reads the row created by a concurrent request instead of failing', async () => {
      at('2026-05-10T12:00:00Z');
      const { service, store } = build();
      const realFind = store.delegate.findUnique.getMockImplementation()!;
      // First lookup misses, then the winner's row appears before create.
      store.delegate.findUnique.mockImplementationOnce(async () => {
        store.rows.push({
          quarterly_report_id: 1,
          club_id: 10,
          club_section_id: 7,
          ecclesiastical_year_id: 2026,
          year: 2026,
          quarter: 2,
          status: 'draft',
          computed_data: null,
        });
        return null;
      });
      store.delegate.findUnique.mockImplementation(realFind);

      await expect(service.generateOnDemand(7, 2026, 2)).resolves.toMatchObject(
        {
          quarterly_report_id: 1,
        },
      );
      expect(store.rows).toHaveLength(1);
    });

    it('rejects a quarter that starts after today', async () => {
      at('2026-05-10T12:00:00Z');
      const { service } = build();
      await expect(service.generateOnDemand(7, 2026, 3)).rejects.toMatchObject({
        code: ErrorCode.REPORT_PERIOD_IN_FUTURE,
      });
    });

    it('uses the Mexico City calendar day at the quarter boundary', async () => {
      // 03:00Z on Oct 1 is still Sep 30 evening in Mexico City.
      at('2026-10-01T03:00:00Z');
      const { service } = build();
      await expect(service.generateOnDemand(7, 2026, 4)).rejects.toMatchObject({
        code: ErrorCode.REPORT_PERIOD_IN_FUTURE,
      });
    });
  });
});

describe('QuarterlyReportsService.freezeDueReports (daily catch-up)', () => {
  const sections = [
    {
      club_section_id: 7,
      active: true,
      created_at: new Date('2020-01-01T00:00:00Z'),
      club_types: { name: 'Conquistadores' },
      clubs: { name: 'A' },
    },
    {
      club_section_id: 8,
      active: true,
      created_at: new Date('2020-01-01T00:00:00Z'),
      club_types: { name: 'Aventureros' },
      clubs: { name: 'A' },
    },
  ];

  function withCatchUp(opts: Parameters<typeof build>[0] = {}) {
    const ctx = build(opts);
    ctx.prisma.club_sections.findMany.mockResolvedValue(sections);
    // Both sections enrolled (active) in both ecclesiastical years.
    for (const id of [7, 8]) {
      for (const yearId of [2425, 2526]) {
        ctx.operating.enrollments.push({
          club_section_id: id,
          ecclesiastical_year_id: yearId,
          status: 'active',
        });
      }
    }
    ctx.data.getSection.mockImplementation(async (id: number) => ({
      club_section_id: id,
      club_id: 10,
      club_type_id: id,
      name: `T${id}`,
      active: true,
      created_at: null,
    }));
    // Ecclesiastical years: Oct-Sep. Current = 2025-10-01.., previous = 2024-10-01..
    ctx.prisma.ecclesiastical_years.findFirst.mockImplementation(
      async ({ where }: any) => {
        if (where.start_date?.lte) {
          return { start_date: new Date('2025-10-01T00:00:00Z') };
        }
        return { start_date: new Date('2024-10-01T00:00:00Z') };
      },
    );
    const octSep = [
      {
        year_id: 2425,
        start_date: utcDay('2024-10-01'),
        end_date: utcDay('2025-09-30'),
      },
      YEARS[2526],
    ];
    ctx.prisma.ecclesiastical_years.findMany.mockResolvedValue(octSep);
    ctx.prisma.ecclesiastical_years.findUnique.mockImplementation(
      async ({ where }: any) =>
        octSep.find((y) => y.year_id === where.year_id) ?? null,
    );
    return ctx;
  }

  it('loops over SECTIONS: one frozen report per section and quarter past grace', async () => {
    const { service, store } = withCatchUp();

    // 2026-04-20: Q2 of 2025-2026 (Jan-Mar) ended Mar 31 (20 days ago > 15)
    // -> due. Q3 (Apr-Jun) still open.
    const result = await service.freezeDueReports(
      15,
      new Date('2026-04-20T12:00:00Z'),
    );

    const frozen = store.rows
      .filter((r) => r.status === 'finalized')
      .map(
        (r) => `${r.club_section_id}:${r.ecclesiastical_year_id}Q${r.quarter}`,
      )
      .sort();
    // Lower bound is 2024-10-01 -> the 4 quarters of 2024-2025 and Q1-Q2 of
    // 2025-2026, 2 sections each.
    expect(frozen).toContain('7:2526Q2');
    expect(frozen).toContain('8:2526Q2');
    expect(frozen).toContain('7:2425Q1');
    expect(frozen.some((k) => k.includes('2526Q3'))).toBe(false);
    const q2 = store.rows.find(
      (r) => r.ecclesiastical_year_id === 2526 && r.quarter === 2,
    );
    expect(q2?.year).toBe(2026);
    expect(result.success).toBe(frozen.length);
    expect(result.success).toBe(2 * 6);
    expect(result.errors).toBe(0);
    // The two sections share a club: both rows carry it as derived column.
    expect(new Set(store.rows.map((r) => r.club_id))).toEqual(new Set([10]));
  });

  it('waits out the grace window: a quarter that ended 10 days ago is not frozen yet', async () => {
    const { service, store } = withCatchUp();

    await service.freezeDueReports(15, new Date('2026-04-10T12:00:00Z'));

    const has = (yearId: number, quarter: number) =>
      store.rows.some(
        (r) => r.ecclesiastical_year_id === yearId && r.quarter === quarter,
      );
    expect(has(2526, 2)).toBe(false);
    expect(has(2526, 1)).toBe(true);
  });

  it('a larger grace pushes the freeze back', async () => {
    const { service, store } = withCatchUp();

    await service.freezeDueReports(30, new Date('2026-04-20T12:00:00Z'));

    expect(
      store.rows.some(
        (r) => r.ecclesiastical_year_id === 2526 && r.quarter === 2,
      ),
    ).toBe(false);
  });

  it('is idempotent: a second run freezes nothing and never recomputes finalized rows', async () => {
    const { service, store, data } = withCatchUp();
    const now = new Date('2026-04-20T12:00:00Z');
    await service.freezeDueReports(15, now);
    const snapshot = JSON.stringify(store.rows);
    data.compute.mockClear();

    const second = await service.freezeDueReports(15, now);

    expect(second.success).toBe(0);
    expect(data.compute).not.toHaveBeenCalled();
    expect(JSON.stringify(store.rows)).toBe(snapshot);
  });

  it('completes a draft left by a previous partial run', async () => {
    const { service, store } = withCatchUp();
    store.rows.push({
      quarterly_report_id: 100,
      club_id: 10,
      club_section_id: 7,
      ecclesiastical_year_id: 2526,
      year: 2026,
      quarter: 2,
      status: 'draft',
      computed_data: null,
    });
    store.delegate.create.mockClear();

    await service.freezeDueReports(15, new Date('2026-04-20T12:00:00Z'));

    expect(store.rows.find((r) => r.quarterly_report_id === 100)!.status).toBe(
      'finalized',
    );
  });

  it('keeps going when one section fails', async () => {
    const { service, store, data } = withCatchUp();
    data.compute.mockImplementation(async (sectionId: number) => {
      if (sectionId === 7) throw new Error('boom');
      return baseData();
    });

    const result = await service.freezeDueReports(
      15,
      new Date('2026-04-20T12:00:00Z'),
    );

    expect(result.errors).toBe(6);
    expect(result.success).toBe(6);
    expect(
      store.rows.filter(
        (r) => r.club_section_id === 8 && r.status === 'finalized',
      ),
    ).toHaveLength(6);
  });

  it('recomputes the drafts of quarters still open, and leaves finalized rows alone', async () => {
    const { service, store, data } = withCatchUp();
    store.rows.push(
      {
        quarterly_report_id: 200,
        club_id: 10,
        club_section_id: 7,
        ecclesiastical_year_id: 2526,
        year: 2026,
        quarter: 3,
        status: 'draft',
        computed_data: null,
      },
      {
        quarterly_report_id: 201,
        club_id: 10,
        club_section_id: 8,
        ecclesiastical_year_id: 2526,
        year: 2026,
        quarter: 3,
        status: 'finalized',
        computed_data: { frozen: true },
      },
    );

    const result = await service.freezeDueReports(
      15,
      new Date('2026-04-20T12:00:00Z'),
    );

    const open = store.rows.find((r) => r.quarterly_report_id === 200)!;
    expect(open.status).toBe('draft');
    expect(open.computed_data).toMatchObject({ quarter: 3 });
    expect(result.refreshed).toBe(1);
    expect(
      store.rows.find((r) => r.quarterly_report_id === 201)!.computed_data,
    ).toEqual({ frozen: true });
    expect(data.compute).toHaveBeenCalled();
  });

  describe('which sections owe a report for a quarter', () => {
    // Due on 2026-04-20: the four quarters of 2024-2025 and Q1-Q2 of 2025-2026.
    const run = async (
      opts: {
        section?: Record<string, unknown>;
        /** Enrollment of 2025-2026; null for none. */
        status?: string | null;
        reports?: { year: number; month: number }[];
      } = {},
    ) => {
      const ctx = withCatchUp();
      ctx.prisma.club_sections.findMany.mockResolvedValue([
        {
          club_section_id: 12,
          active: true,
          created_at: new Date('2020-01-01T00:00:00Z'),
          club_types: { name: 'Guías Mayores' },
          clubs: { name: 'A' },
          ...opts.section,
        },
      ]);
      const status = opts.status === undefined ? 'active' : opts.status;
      if (status !== null) {
        ctx.operating.enrollments.push({
          club_section_id: 12,
          ecclesiastical_year_id: 2526,
          status,
        });
      }
      for (const report of opts.reports ?? []) {
        ctx.operating.reports.push({ club_section_id: 12, ...report });
      }
      await ctx.service.freezeDueReports(15, new Date('2026-04-20T12:00:00Z'));
      return ctx.store.rows
        .filter((r) => r.club_section_id === 12)
        .map((r) => `${r.ecclesiastical_year_id}Q${r.quarter}`)
        .sort();
    };

    it('an active enrollment owes the quarters of its year only', async () => {
      expect(await run()).toEqual(['2526Q1', '2526Q2']);
    });

    it('a closed enrollment owes them too', async () => {
      expect(await run({ status: 'closed' })).toEqual(['2526Q1', '2526Q2']);
    });

    it('a section without an enrollment owes nothing, even if it is active', async () => {
      expect(await run({ status: null })).toEqual([]);
    });

    it('a pending enrollment owes only the quarters where it has a monthly report', async () => {
      expect(
        await run({
          status: 'pending_validation',
          reports: [{ year: 2025, month: 11 }],
        }),
      ).toEqual(['2526Q1']);
      expect(await run({ status: 'pending_validation' })).toEqual([]);
    });

    it('a rejected enrollment owes nothing without reports', async () => {
      expect(await run({ status: 'rejected' })).toEqual([]);
    });

    it('a report of a month without an enrollment of the year still makes it owed', async () => {
      expect(
        await run({ status: null, reports: [{ year: 2026, month: 1 }] }),
      ).toEqual(['2526Q2']);
    });

    it('skips quarters before the section existed', async () => {
      expect(
        await run({
          section: { created_at: new Date('2026-02-10T00:00:00Z') },
        }),
      ).toEqual(['2526Q2']);
    });

    it('a section enabled on the last day of a quarter owes only that month', async () => {
      expect(
        await run({
          section: { created_at: new Date('2026-03-31T18:00:00Z') },
        }),
      ).toEqual(['2526Q2']);
    });

    it('a report in a month wins over the creation date', async () => {
      // Nov 2025 predates the section, but a monthly report exists there.
      // Q2 (Jan-Mar 2026) has an applicable month (March) but the pending
      // enrollment reported nothing in it.
      expect(
        await run({
          section: { created_at: new Date('2026-03-15T00:00:00Z') },
          status: 'pending_validation',
          reports: [{ year: 2025, month: 11 }],
        }),
      ).toEqual(['2526Q1']);
    });

    it('a disabled section with an active enrollment owes like the delivery screen', async () => {
      expect(await run({ section: { active: false } })).toEqual([
        '2526Q1',
        '2526Q2',
      ]);
    });
  });

  it('does nothing when no ecclesiastical year has started', async () => {
    const { service, prisma, store } = build();
    prisma.ecclesiastical_years.findFirst.mockResolvedValue(null);

    const result = await service.freezeDueReports(
      15,
      new Date('2026-04-20T12:00:00Z'),
    );

    expect(result).toEqual({
      success: 0,
      skipped: 0,
      errors: 0,
      refreshed: 0,
    });
    expect(store.rows).toHaveLength(0);
  });
});

describe('QuarterlyReportsService division scope', () => {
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
      quarterly_reports: {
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
    const service = new QuarterlyReportsService(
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

    expect(prisma.quarterly_reports.count).toHaveBeenCalledWith({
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

    expect(prisma.quarterly_reports.count).toHaveBeenCalledWith({
      where: { club: { local_fields: { unions: { division_id: 5 } } } },
    });
  });

  it('list: a division actor without a derivable division is ADMIN_USER_SCOPE_MISSING', async () => {
    const { service, prisma } = setup(profile(['director-dia']));

    await expect(service.listForAdmin('dia-user', {})).rejects.toMatchObject({
      code: ErrorCode.ADMIN_USER_SCOPE_MISSING,
    });
    expect(prisma.quarterly_reports.count).not.toHaveBeenCalled();
  });

  it('list: super-admin stays global', async () => {
    const { service, prisma } = setup(profile(['super-admin'], DIVISION));

    await service.listForAdmin('admin-user', {});

    expect(prisma.quarterly_reports.count).toHaveBeenCalledWith({ where: {} });
  });

  it('list: the clubSectionId filter narrows to one section', async () => {
    const { service, prisma } = setup(profile(['super-admin']));

    await service.listForAdmin('admin-user', { clubSectionId: 7 });

    expect(prisma.quarterly_reports.count).toHaveBeenCalledWith({
      where: { club_section_id: 7 },
    });
    expect(prisma.quarterly_reports.findMany.mock.calls[0][0].include).toEqual(
      expect.objectContaining({
        club_section: {
          select: {
            club_section_id: true,
            club_types: { select: { name: true } },
          },
        },
      }),
    );
  });

  it('list: items expose club_section { club_section_id, club_type { name } }', async () => {
    const { service, prisma } = setup(profile(['super-admin']));
    prisma.quarterly_reports.findMany.mockResolvedValue([
      {
        quarterly_report_id: 1,
        club_section: {
          club_section_id: 7,
          club_types: { name: 'Conquistadores' },
        },
      },
    ]);

    const { items } = await service.listForAdmin('admin-user', {});

    expect(items[0].club_section).toEqual({
      club_section_id: 7,
      club_type: { name: 'Conquistadores' },
    });
  });

  it('list: a union actor stays on its own union (unchanged)', async () => {
    const { service, prisma } = setup(
      profile(['director-union'], { union: { id: 20, name: 'U' } }),
    );

    await service.listForAdmin('union-user', { unionId: 99 });

    expect(prisma.quarterly_reports.count).toHaveBeenCalledWith({
      where: { club: { local_fields: { union_id: 20 } } },
    });
  });

  it('by id: the lookup is cut to the division and a report outside it is 404', async () => {
    const { service, prisma } = setup(profile(['director-dia'], DIVISION));

    await expect(
      service.assertReportVisibleToActor('dia-user', 77),
    ).rejects.toMatchObject({ code: ErrorCode.QUARTERLY_REPORT_NOT_FOUND });

    expect(prisma.quarterly_reports.findFirst).toHaveBeenCalledWith({
      where: {
        quarterly_report_id: 77,
        club: { local_fields: { unions: { division_id: 5 } } },
      },
      select: { quarterly_report_id: true },
    });
  });

  it('by id: a report inside the division is allowed', async () => {
    const { service, prisma } = setup(profile(['director-dia'], DIVISION));
    prisma.quarterly_reports.findFirst.mockResolvedValue({
      quarterly_report_id: 77,
    });

    await expect(
      service.assertReportVisibleToActor('dia-user', 77),
    ).resolves.toBeUndefined();
  });

  it('by id: platform admins are not cut (unchanged)', async () => {
    const { service, prisma } = setup(profile(['super-admin']));
    prisma.quarterly_reports.findFirst.mockResolvedValue({
      quarterly_report_id: 77,
    });

    await service.assertReportVisibleToActor('admin-user', 77);

    expect(prisma.quarterly_reports.findFirst).toHaveBeenCalledWith({
      where: { quarterly_report_id: 77 },
      select: { quarterly_report_id: true },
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

  it.each([
    ['missing', null],
    ['inactive', { club_section_id: 7, active: false, main_club_id: 10 }],
    [
      'without a club',
      { club_section_id: 7, active: true, main_club_id: null },
    ],
  ])('generate: a %s section answers 404', async (_name, row) => {
    const { service, prisma } = setup(profile(['super-admin']));
    prisma.club_sections.findUnique.mockResolvedValue(row);

    await expect(
      service.assertSectionVisibleToActor('admin-user', 7),
    ).rejects.toMatchObject({
      code: ErrorCode.QUARTERLY_REPORT_SECTION_NOT_FOUND,
    });
  });
});

describe('QuarterlyReportsService club-role visibility (own sections only)', () => {
  /** A club director holding current assignments in the given sections. */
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
      quarterly_reports: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      clubs: {
        findUnique: jest.fn().mockResolvedValue({ club_id: 10 }),
        findFirst: jest.fn().mockResolvedValue({ club_id: 10 }),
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
    const service = new QuarterlyReportsService(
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

    expect(prisma.quarterly_reports.count.mock.calls[0][0].where).toEqual({
      club_section_id: { in: [7, 9] },
      club: { club_sections: { some: { club_section_id: { in: [7, 9] } } } },
    });
  });

  it('a section filter outside the actor sections matches nothing', async () => {
    const { service, prisma } = setup(clubProfile([7]));

    await service.listForAdmin('club-user', { clubSectionId: 8 });

    expect(prisma.quarterly_reports.count.mock.calls[0][0].where).toMatchObject(
      { club_section_id: { in: [] } },
    );
  });

  it('a section filter inside the actor sections narrows to it', async () => {
    const { service, prisma } = setup(clubProfile([7, 9]));

    await service.listForAdmin('club-user', { clubSectionId: 9 });

    expect(prisma.quarterly_reports.count.mock.calls[0][0].where).toMatchObject(
      { club_section_id: 9 },
    );
  });

  it('detail of another section of the same club is 404 (like an out-of-scope report)', async () => {
    const { service, prisma } = setup(clubProfile([7]));

    await expect(
      service.assertReportVisibleToActor('club-user', 55),
    ).rejects.toMatchObject({ code: ErrorCode.QUARTERLY_REPORT_NOT_FOUND });

    expect(prisma.quarterly_reports.findFirst.mock.calls[0][0].where).toEqual({
      quarterly_report_id: 55,
      club_section_id: { in: [7] },
      club: { club_sections: { some: { club_section_id: { in: [7] } } } },
    });
  });

  it('generate for a section the actor does not hold is 403', async () => {
    const { service } = setup(clubProfile([8]));

    await expect(
      service.assertSectionVisibleToActor('club-user', 7),
    ).rejects.toMatchObject({ code: ErrorCode.GUARD_PERMISSION_DENIED });
  });

  describe('club routes', () => {
    it('limits a club role to the sections of its current assignments', async () => {
      const { service } = setup(clubProfile([7, 9]));

      await expect(
        service.assertPeriodicReportsAccess('club-user'),
      ).resolves.toEqual([7, 9]);
    });

    it('does not limit territorial roles', async () => {
      const { service } = setup(clubProfile([7], ['director-lf']));

      await expect(
        service.assertPeriodicReportsAccess('lf-user'),
      ).resolves.toBeUndefined();
    });

    it('does not limit the district pastor (pastorDistrictGrant)', async () => {
      const { service } = setup(clubProfile([], ['pastor']));

      await expect(
        service.assertPeriodicReportsAccess('pastor', {
          pastorDistrictGrant: true,
        }),
      ).resolves.toBeUndefined();
    });

    it('still denies coordinator-only actors', async () => {
      const { service } = setup(clubProfile([], ['coordinator']));

      await expect(
        service.assertPeriodicReportsAccess('coord'),
      ).rejects.toMatchObject({ code: ErrorCode.PERIODIC_REPORTS_FORBIDDEN });
    });

    it('list returns one row per section and narrows by the limit and sectionId', async () => {
      const { service, prisma } = setup(clubProfile([7, 9]));
      prisma.quarterly_reports.findMany.mockResolvedValue([
        {
          quarterly_report_id: 1,
          club_section: { club_section_id: 7, club_types: { name: 'C' } },
        },
      ]);

      const rows = await service.listForClub(10, {
        ecclesiasticalYearId: 2026,
        sectionId: 9,
        sectionLimit: [7, 9],
      });

      expect(prisma.quarterly_reports.findMany.mock.calls[0][0]).toMatchObject({
        where: {
          club_id: 10,
          club_section_id: 9,
          ecclesiastical_year_id: 2026,
        },
        orderBy: [
          { ecclesiastical_year: { start_date: 'desc' } },
          { quarter: 'desc' },
          { club_section_id: 'asc' },
        ],
      });
      expect(rows[0].club_section.club_type).toEqual({ name: 'C' });
    });

    it('list without sectionId returns every section the actor may see', async () => {
      const { service, prisma } = setup(clubProfile([7, 9]));

      await service.listForClub(10, { sectionLimit: [7] });

      expect(prisma.quarterly_reports.findMany.mock.calls[0][0].where).toEqual({
        club_id: 10,
        club_section_id: { in: [7] },
      });
    });

    it('a territorial list is not narrowed by section', async () => {
      const { service, prisma } = setup(clubProfile([7], ['director-lf']));

      await service.listForClub(10, {});

      expect(prisma.quarterly_reports.findMany.mock.calls[0][0].where).toEqual({
        club_id: 10,
      });
    });

    it('detail of another section of the club is 404', async () => {
      const { service, prisma } = setup(clubProfile([7]));

      await expect(
        service.assertReportBelongsToClub(10, 55, [7]),
      ).rejects.toMatchObject({ code: ErrorCode.QUARTERLY_REPORT_NOT_FOUND });
      expect(prisma.quarterly_reports.findFirst).toHaveBeenCalledWith({
        where: {
          quarterly_report_id: 55,
          club_id: 10,
          club_section_id: { in: [7] },
        },
        select: { quarterly_report_id: true },
      });
    });

    it('without a limit only the club is checked', async () => {
      const { service, prisma } = setup(clubProfile([7]));
      prisma.quarterly_reports.findFirst.mockResolvedValue({
        quarterly_report_id: 55,
      });

      await service.assertReportBelongsToClub(10, 55);

      expect(prisma.quarterly_reports.findFirst).toHaveBeenCalledWith({
        where: { quarterly_report_id: 55, club_id: 10 },
        select: { quarterly_report_id: true },
      });
    });
  });
});
