import {
  loadOperatingSections,
  loadOwedMonths,
  owedMonthsOf,
  owesPeriod,
} from './operating-sections';
import {
  operatingTables,
  type OperatingEnrollmentRow,
  type OperatingReportRow,
} from './operating-sections.testing';

const utc = (iso: string) => new Date(`${iso}T00:00:00Z`);
const YEAR = {
  year_id: 1,
  start_date: utc('2026-01-01'),
  end_date: utc('2026-12-31'),
};

function prismaWith(
  enrollments: OperatingEnrollmentRow[],
  reports: OperatingReportRow[] = [],
) {
  const tables = operatingTables({ enrollments, reports });
  return {
    ecclesiastical_years: { findMany: jest.fn().mockResolvedValue([YEAR]) },
    club_enrollments: tables.club_enrollments,
    monthly_reports: tables.monthly_reports,
  } as never;
}

const enrolled = (id: number, status: string): OperatingEnrollmentRow => ({
  club_section_id: id,
  ecclesiastical_year_id: 1,
  status,
});

const months = (...list: number[]) =>
  list.map((month) => ({ year: 2026, month }));

describe('loadOperatingSections', () => {
  it('active and closed enrollments operate every month of their year', async () => {
    const operating = await loadOperatingSections(
      prismaWith([enrolled(1, 'active'), enrolled(2, 'closed')]),
      [1, 2],
      months(3),
    );
    expect([...operating.get('2026-3')!].sort()).toEqual([1, 2]);
  });

  it('no enrollment, pending or rejected: only the months with a report', async () => {
    const operating = await loadOperatingSections(
      prismaWith(
        [enrolled(2, 'pending_validation'), enrolled(3, 'rejected')],
        [{ club_section_id: 2, year: 2026, month: 4 }],
      ),
      [1, 2, 3],
      months(3, 4),
    );
    expect([...operating.get('2026-3')!]).toEqual([]);
    expect([...operating.get('2026-4')!]).toEqual([2]);
  });
});

describe('loadOwedMonths', () => {
  const section = (id: number, created = '2020-01-01') => ({
    club_section_id: id,
    created_at: utc(created),
  });

  it('owes the operating months from the creation month on', async () => {
    const owed = await loadOwedMonths(
      prismaWith([enrolled(1, 'active')]),
      [section(1, '2026-05-20')],
      months(4, 5, 6),
    );
    expect(owed.get(1)).toEqual(months(5, 6));
  });

  it('a report before the creation month is still owed', async () => {
    const owed = await loadOwedMonths(
      prismaWith(
        [enrolled(1, 'pending_validation')],
        [{ club_section_id: 1, year: 2026, month: 4 }],
      ),
      [section(1, '2026-05-20')],
      months(4, 5, 6),
    );
    expect(owed.get(1)).toEqual(months(4));
  });

  it('a section that operates no month is left out', async () => {
    const owed = await loadOwedMonths(
      prismaWith([enrolled(2, 'rejected')]),
      [section(1), section(2)],
      months(4, 5, 6),
    );
    expect(owed.size).toBe(0);
  });
});

describe('owesPeriod', () => {
  it('is owed when one month of the period is owed', () => {
    expect(owesPeriod(months(6, 7), months(4, 5, 6))).toBe(true);
    expect(owesPeriod(months(7), months(4, 5, 6))).toBe(false);
    expect(owesPeriod(undefined, months(4, 5, 6))).toBe(false);
  });
});

describe('owedMonthsOf', () => {
  const Q = [
    { year: 2026, month: 1 },
    { year: 2026, month: 2 },
    { year: 2026, month: 3 },
  ];

  it('an operating section owes every applicable month', () => {
    expect(
      owedMonthsOf(Q, {
        createdAt: null,
        reported: new Set(),
        operatesMonth: () => true,
      }),
    ).toEqual(Q);
  });

  it('a section that does not operate owes only the months it reported', () => {
    expect(
      owedMonthsOf(Q, {
        createdAt: null,
        reported: new Set(['2026-2']),
        operatesMonth: () => false,
      }),
    ).toEqual([{ year: 2026, month: 2 }]);
  });

  it('skips the months before the creation month unless reported', () => {
    expect(
      owedMonthsOf(Q, {
        createdAt: utc('2026-02-15'),
        reported: new Set(['2026-1']),
        operatesMonth: () => true,
      }),
    ).toEqual(Q);
    expect(
      owedMonthsOf(Q, {
        createdAt: utc('2026-02-15'),
        reported: new Set(),
        operatesMonth: () => true,
      }),
    ).toEqual([
      { year: 2026, month: 2 },
      { year: 2026, month: 3 },
    ]);
  });

  it('asks month by month whether the section operates', () => {
    expect(
      owedMonthsOf(Q, {
        createdAt: null,
        reported: new Set(),
        operatesMonth: (m) => m.month !== 2,
      }),
    ).toEqual([
      { year: 2026, month: 1 },
      { year: 2026, month: 3 },
    ]);
  });
});
