import { MemberOfMonthCronService } from './member-of-month-cron.service';
import { MemberOfMonthService } from './member-of-month.service';

type Enrollment = {
  club_section_id: number;
  ecclesiastical_year_id: number;
  status: string;
};
type Report = { club_section_id: number; year: number; month: number };

describe('MemberOfMonthCronService', () => {
  const data: {
    sections: number[];
    evaluated: number[];
    enrollments: Enrollment[];
    reports: Report[];
  } = { sections: [], evaluated: [], enrollments: [], reports: [] };

  const prisma = {
    member_of_month_evaluations: {
      findMany: jest.fn(async () =>
        data.evaluated.map((id) => ({ club_section_id: id })),
      ),
    },
    club_sections: {
      findMany: jest.fn(async () =>
        data.sections.map((id) => ({
          club_section_id: id,
          club_types: { name: 'Conquistadores' },
        })),
      ),
    },
    ecclesiastical_years: {
      findMany: jest.fn(async () => [
        {
          year_id: 1,
          start_date: new Date('2026-01-01T00:00:00Z'),
          end_date: new Date('2026-12-31T00:00:00Z'),
        },
      ]),
    },
    club_enrollments: {
      findMany: jest.fn(async ({ where }: any) =>
        data.enrollments.filter(
          (row) =>
            where.club_section_id.in.includes(row.club_section_id) &&
            where.ecclesiastical_year_id.in.includes(
              row.ecclesiastical_year_id,
            ) &&
            where.status.in.includes(row.status),
        ),
      ),
    },
    monthly_reports: {
      findMany: jest.fn(async ({ where }: any) =>
        data.reports
          .filter(
            (row) =>
              where.club_enrollment.club_section_id.in.includes(
                row.club_section_id,
              ) &&
              where.OR.some(
                (m: Report) => m.year === row.year && m.month === row.month,
              ),
          )
          .map((row) => ({
            year: row.year,
            month: row.month,
            club_enrollment: { club_section_id: row.club_section_id },
          })),
      ),
    },
  };
  // The real selection (operating sections without an evaluation row) over
  // the in-memory tables above; only the evaluation itself is mocked.
  const memberOfMonthService = {
    runEvaluation: jest.fn(),
    findSectionsToEvaluate: jest.fn((year: number, month: number) =>
      MemberOfMonthService.prototype.findSectionsToEvaluate.call(
        { prisma },
        year,
        month,
      ),
    ),
  };
  const cronLogger = {
    track: jest.fn((_name: string, fn: () => Promise<unknown>) => fn()),
  };
  const runLock = {
    runExclusive: jest.fn((_name: string, _ttl: number, fn: () => unknown) =>
      fn(),
    ),
  };
  const ecclesiasticalYears = { findYearClosingInMonth: jest.fn() };

  const build = () =>
    new MemberOfMonthCronService(
      memberOfMonthService as any,
      cronLogger as any,
      runLock as any,
      ecclesiasticalYears as any,
    );

  const enrolled = (id: number, status = 'active'): Enrollment => ({
    club_section_id: id,
    ecclesiastical_year_id: 1,
    status,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    data.sections = [1];
    data.evaluated = [];
    data.enrollments = [enrolled(1)];
    data.reports = [];
    ecclesiasticalYears.findYearClosingInMonth.mockResolvedValue(null);
    memberOfMonthService.runEvaluation.mockResolvedValue({ winners: [] });
  });

  const evaluatedSections = () =>
    memberOfMonthService.runEvaluation.mock.calls.map((call) => call[0]);

  describe('only sections that operate the month are evaluated', () => {
    it('a section without an enrollment of the year is not evaluated', async () => {
      data.sections = [1, 2];
      data.enrollments = [enrolled(1)];

      await build().handleAutoEvaluate(new Date('2026-12-01T06:05:00Z'));

      expect(evaluatedSections()).toEqual([1]);
    });

    it('closed enrollments operate their months; pending ones do not', async () => {
      data.sections = [1, 2, 3, 4];
      data.enrollments = [
        enrolled(1, 'active'),
        enrolled(2, 'closed'),
        enrolled(3, 'pending_validation'),
        enrolled(4, 'rejected'),
      ];

      await build().handleAutoEvaluate(new Date('2026-12-01T06:05:00Z'));

      expect(evaluatedSections()).toEqual([1, 2]);
    });

    it('a pending enrollment operates only the months it has a report for', async () => {
      data.sections = [3];
      data.enrollments = [enrolled(3, 'pending_validation')];
      data.reports = [{ club_section_id: 3, year: 2026, month: 10 }];

      await build().handleAutoEvaluate(new Date('2026-11-01T06:05:00Z'));
      expect(evaluatedSections()).toEqual([3]);

      memberOfMonthService.runEvaluation.mockClear();
      await build().handleAutoEvaluate(new Date('2026-12-01T06:05:00Z'));
      expect(evaluatedSections()).toEqual([]);
    });
  });

  it('reads the previous month in the year zone: 2027-01-01 05:30Z is still Dec 31 in Mexico, so it evaluates November', async () => {
    await build().handleAutoEvaluate(new Date('2027-01-01T05:30:00Z'));

    expect(ecclesiasticalYears.findYearClosingInMonth).toHaveBeenCalledWith(
      2026,
      11,
    );
    expect(memberOfMonthService.runEvaluation).toHaveBeenCalledWith(
      1,
      11,
      2026,
      { source: 'auto' },
    );
  });

  it('evaluates the previous month once the 1st has started in Mexico', async () => {
    await build().handleAutoEvaluate(new Date('2026-12-01T06:05:00Z'));

    expect(memberOfMonthService.runEvaluation).toHaveBeenCalledWith(
      1,
      11,
      2026,
      { source: 'auto' },
    );
  });

  it('resumes: sections that already have an evaluation row for the month are skipped', async () => {
    data.evaluated = [1];
    data.sections = [1, 2];
    data.enrollments = [enrolled(1), enrolled(2)];

    await build().handleAutoEvaluate(new Date('2026-12-02T06:05:00Z'));

    expect(prisma.member_of_month_evaluations.findMany).toHaveBeenCalledWith({
      where: { year: 2026, month: 11 },
      select: { club_section_id: true },
    });
    expect(memberOfMonthService.runEvaluation).toHaveBeenCalledTimes(1);
    expect(memberOfMonthService.runEvaluation).toHaveBeenCalledWith(
      2,
      11,
      2026,
      { source: 'auto' },
    );
  });

  it('leaves the closing month of an ecclesiastical year to the year-end closing', async () => {
    ecclesiasticalYears.findYearClosingInMonth.mockResolvedValue({
      year_id: 1,
      end_date: new Date('2026-12-31T00:00:00Z'),
    });

    await build().handleAutoEvaluate(new Date('2027-01-01T06:05:00Z'));

    expect(ecclesiasticalYears.findYearClosingInMonth).toHaveBeenCalledWith(
      2026,
      12,
    );
    expect(prisma.club_sections.findMany).not.toHaveBeenCalled();
    expect(memberOfMonthService.runEvaluation).not.toHaveBeenCalled();
  });

  it('keeps going when one section fails', async () => {
    data.sections = [1, 2];
    data.enrollments = [enrolled(1), enrolled(2)];
    memberOfMonthService.runEvaluation
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ winners: [{ user_id: 'u1' }] });

    await expect(
      build().handleAutoEvaluate(new Date('2026-12-01T06:05:00Z')),
    ).resolves.toBeUndefined();
    expect(memberOfMonthService.runEvaluation).toHaveBeenCalledTimes(2);
  });
});
