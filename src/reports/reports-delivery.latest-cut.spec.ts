import { ReportsDeliveryService } from './reports-delivery.service';

/**
 * `loadLatestCutMonthStates` (the club list signal) must give the same month
 * and states as the rows of the annual board (`loadPeriodicRows`), which it
 * replaces for this one question. The reference below is that old derivation.
 */

const YEAR = {
  year_id: 1,
  start_date: new Date('2026-01-01T00:00:00.000Z'),
  end_date: new Date('2026-12-31T00:00:00.000Z'),
  active: true,
};

type Sec = { id: number; created: string };
const SECTIONS: Sec[] = [
  { id: 1, created: '2025-01-01T00:00:00Z' }, // delivered with data
  { id: 2, created: '2025-01-01T00:00:00Z' }, // delivered empty
  { id: 3, created: '2025-01-01T00:00:00Z' }, // enrolled, no report: late
  { id: 4, created: '2025-01-01T00:00:00Z' }, // closed_undelivered
  { id: 5, created: '2025-01-01T00:00:00Z' }, // no enrollment: owes nothing
  { id: 6, created: '2025-01-01T00:00:00Z' }, // pending enrollment, no report
  { id: 7, created: '2026-12-10T00:00:00Z' }, // created after November
  { id: 8, created: '2025-01-01T00:00:00Z' }, // draft report, pending enrollment
  { id: 9, created: '2025-01-01T00:00:00Z' }, // draft report, active enrollment
  { id: 10, created: '2025-01-01T00:00:00Z' }, // two enrollments, one owes
];

const ENROLLMENTS: { section: number; status: string }[] = [
  { section: 1, status: 'active' },
  { section: 2, status: 'active' },
  { section: 3, status: 'active' },
  { section: 4, status: 'active' },
  { section: 6, status: 'pending' },
  { section: 7, status: 'active' },
  { section: 8, status: 'pending' },
  { section: 9, status: 'active' },
  { section: 10, status: 'pending' },
  { section: 10, status: 'closed' },
];

type Rep = {
  section: number;
  year: number;
  month: number;
  status: string;
  withData: boolean;
  enrollmentStatus: string;
};
const rep = (
  section: number,
  month: number,
  status: string,
  withData = false,
  enrollmentStatus = 'active',
): Rep => ({ section, year: 2026, month, status, withData, enrollmentStatus });

const REPORTS: Rep[] = [
  rep(1, 11, 'submitted', true),
  rep(2, 11, 'submitted', false),
  rep(4, 11, 'closed_undelivered'),
  rep(8, 11, 'draft', false, 'pending'),
  rep(9, 11, 'draft'),
  // Older months and other sections, to prove only the latest month matters.
  rep(3, 10, 'submitted', true),
  rep(1, 10, 'submitted', true),
  rep(5, 9, 'submitted', true),
];

function matchesWhere(report: Rep, where: any): boolean {
  const ids: number[] = where.club_enrollment.club_section_id.in;
  if (!ids.includes(report.section)) return false;
  return (where.OR as { year: number; month: number }[]).some(
    (m) => m.year === report.year && m.month === report.month,
  );
}

function build(sections: Sec[] = SECTIONS) {
  const prisma: any = {
    ecclesiastical_years: { findFirst: jest.fn(async () => YEAR) },
    system_config: { findUnique: jest.fn(async () => null) },
    club_sections: {
      findMany: jest.fn(async (args: any) => {
        const ids: number[] = args.where.AND[0].club_section_id.in;
        return sections
          .filter((s) => ids.includes(s.id))
          .map((s) => ({
            club_section_id: s.id,
            created_at: new Date(s.created),
            active: true,
          }));
      }),
    },
    club_enrollments: {
      findMany: jest.fn(async (args: any) =>
        ENROLLMENTS.filter((e) =>
          (args.where.club_section_id.in as number[]).includes(e.section),
        ).map((e) => ({ club_section_id: e.section, status: e.status })),
      ),
    },
    monthly_reports: {
      findMany: jest.fn(async (args: any) =>
        REPORTS.filter((r) => matchesWhere(r, args.where)).map((r) => ({
          monthly_report_id: `r-${r.section}-${r.month}`,
          year: r.year,
          month: r.month,
          status: r.status,
          submitted_at: r.status === 'submitted' ? new Date() : null,
          manual_data: r.withData ? { manual_data_id: 'm' } : null,
          club_enrollment: {
            club_section_id: r.section,
            status: r.enrollmentStatus,
          },
        })),
      ),
    },
    annual_reports: { findMany: jest.fn(async () => []) },
  };
  const service = new ReportsDeliveryService(
    prisma,
    {} as never,
    {} as never,
    { getFreezeGraceDays: jest.fn(async () => 7) } as never,
    {} as never,
    {} as never,
  );
  return { service, prisma };
}

/** The old derivation: the board's rows, then the latest month with a cut. */
async function reference(
  service: ReportsDeliveryService,
  ids: number[],
  now: Date,
) {
  const svc = service as any;
  const ctx = await svc.resolvePeriodicContext({ kind: 'annual' }, now);
  const rows = await svc.loadPeriodicRows(
    {
      level: 'club',
      id: null,
      name: null,
      path: [],
      childLevel: 'section',
      sectionWhere: { club_section_id: { in: ids } },
    },
    ctx,
    now,
    undefined,
  );
  let latest: { year: number; month: number } | null = null;
  for (const row of rows) {
    for (const m of row.months) {
      if (m.state === 'not_started' || m.cut_at.getTime() > now.getTime()) {
        continue;
      }
      if (!latest || m.year * 12 + m.month > latest.year * 12 + latest.month) {
        latest = { year: m.year, month: m.month };
      }
    }
  }
  const bySection = new Map<number, { state: string; days_late: number }>();
  if (latest) {
    for (const row of rows) {
      const m = row.months.find(
        (x: any) => x.year === latest.year && x.month === latest.month,
      );
      if (m) {
        bySection.set(row.section.club_section_id, {
          state: m.state,
          days_late: m.days_late,
        });
      }
    }
  }
  return { month: latest, bySection };
}

const NOWS = [
  '2026-12-15T12:00:00Z', // November's cut (Dec 5) passed
  '2026-12-04T12:00:00Z', // only October's passed
  '2026-02-10T12:00:00Z', // January's cut passed
  '2026-01-10T12:00:00Z', // no cut of the year yet
  '2027-01-02T12:00:00Z', // the closing month (December) is due
];

describe('loadLatestCutMonthStates equals the periodic rows', () => {
  const seen = new Set<string>();

  it.each(NOWS)('at %s', async (iso) => {
    const now = new Date(iso);
    const { service } = build();
    const ids = SECTIONS.map((s) => s.id);

    const expected = await reference(service, ids, now);
    const actual = await service.loadLatestCutMonthStates(
      SECTIONS.map((s) => ({
        club_section_id: s.id,
        created_at: new Date(s.created),
      })),
      now,
    );
    const withYear = await service.loadLatestCutMonthStates(
      SECTIONS.map((s) => ({
        club_section_id: s.id,
        created_at: new Date(s.created),
      })),
      now,
      YEAR,
    );

    expect(actual.month).toEqual(expected.month);
    expect(Object.fromEntries(actual.bySection)).toEqual(
      Object.fromEntries(expected.bySection),
    );
    expect(Object.fromEntries(withYear.bySection)).toEqual(
      Object.fromEntries(expected.bySection),
    );
    for (const value of actual.bySection.values()) seen.add(value.state);
  });

  it('covers delivered, empty, late and closed_undelivered', () => {
    expect([...seen].sort()).toEqual(
      ['closed_undelivered', 'delivered', 'empty', 'late'].sort(),
    );
  });

  it('reads one month of reports and no territory rows', async () => {
    const { service, prisma } = build();

    const result = await service.loadLatestCutMonthStates(
      SECTIONS.map((s) => ({
        club_section_id: s.id,
        created_at: new Date(s.created),
      })),
      new Date('2026-12-15T12:00:00Z'),
      YEAR,
    );

    expect(result.month).toEqual({ year: 2026, month: 11 });
    expect(result.bySection.get(3)).toEqual({ state: 'late', days_late: 9 });
    expect(prisma.club_sections.findMany).not.toHaveBeenCalled();
    expect(prisma.annual_reports.findMany).not.toHaveBeenCalled();
    expect(prisma.ecclesiastical_years.findFirst).not.toHaveBeenCalled();
    expect(prisma.monthly_reports.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.monthly_reports.findMany.mock.calls[0][0].where.OR).toEqual([
      { year: 2026, month: 11 },
    ]);
  });

  it('falls back to an older month when nobody owes the newest', async () => {
    const only = SECTIONS.filter((s) => s.id === 5);
    const { service } = build(only);
    const now = new Date('2026-12-15T12:00:00Z');

    const expected = await reference(service, [5], now);
    const actual = await service.loadLatestCutMonthStates(
      [{ club_section_id: 5, created_at: new Date(only[0].created) }],
      now,
      YEAR,
    );

    expect(expected.month).toEqual({ year: 2026, month: 9 });
    expect(actual.month).toEqual(expected.month);
    expect(Object.fromEntries(actual.bySection)).toEqual(
      Object.fromEntries(expected.bySection),
    );
  });
});
