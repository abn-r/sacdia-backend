import {
  parseRegenerateOptions,
  runRegeneration,
  RegenerateUsageError,
  type RegenerateDependencies,
} from './regenerate-periodic-reports';

const utc = (iso: string) => new Date(`${iso}T00:00:00Z`);

function setup() {
  const submitted = [
    // Section 7: Q1 and Q2 2026 (ecclesiastical year 3, Oct 2025 - Sep 2026).
    { year: 2026, month: 2, club_enrollment: { club_section_id: 7 } },
    { year: 2026, month: 3, club_enrollment: { club_section_id: 7 } },
    { year: 2026, month: 5, club_enrollment: { club_section_id: 7 } },
    // Section 8 of the same club: its own targets.
    { year: 2026, month: 5, club_enrollment: { club_section_id: 8 } },
  ];
  const quarterly = {
    getOrCreateDraft: jest.fn(
      async (sectionId: number, y: number, q: number) => ({
        quarterly_report_id: sectionId * 100 + y + q,
      }),
    ),
    refreshDraft: jest.fn().mockResolvedValue(undefined),
    freezeReport: jest.fn().mockResolvedValue(true),
  };
  const annual = {
    getOrCreateDraft: jest.fn(async (sectionId: number, yearId: number) => ({
      annual_report_id: sectionId * 10 + yearId,
    })),
    refreshDraft: jest.fn().mockResolvedValue(undefined),
    freezeReport: jest.fn().mockResolvedValue(true),
  };
  const prisma = {
    monthly_reports: {
      findMany: jest.fn().mockResolvedValue(submitted),
    },
    ecclesiastical_years: {
      findMany: jest.fn().mockResolvedValue([
        {
          year_id: 3,
          start_date: utc('2025-10-01'),
          end_date: utc('2026-09-30'),
        },
      ]),
    },
  };
  const logger = { info: jest.fn(), error: jest.fn() };
  const deps = {
    prisma,
    quarterly,
    annual,
    graceDays: 15,
    // Q1 ended Mar 31 (> 15 days ago); Q2 ends Jun 30 (not yet); year ends Sep 30.
    today: utc('2026-04-20'),
    logger,
  } as unknown as RegenerateDependencies;
  return { deps, prisma, quarterly, annual, logger };
}

describe('periodic reports regeneration script', () => {
  it('is a dry-run by default and writes only with --apply', () => {
    expect(parseRegenerateOptions([])).toEqual({
      apply: false,
      dryRun: true,
      sectionId: undefined,
    });
    expect(parseRegenerateOptions(['--apply', '--section', '7'])).toEqual({
      apply: true,
      dryRun: false,
      sectionId: 7,
    });
    expect(() => parseRegenerateOptions(['--apply', '--dry-run'])).toThrow(
      RegenerateUsageError,
    );
    expect(() => parseRegenerateOptions(['--section', 'x'])).toThrow(
      RegenerateUsageError,
    );
    expect(() => parseRegenerateOptions(['--wat'])).toThrow(
      RegenerateUsageError,
    );
  });

  it('dry-run lists the targets and writes nothing', async () => {
    const { deps, quarterly, annual, logger } = setup();

    const result = await runRegeneration(deps, parseRegenerateOptions([]));

    expect(result.quarterly.targets).toBe(3); // 7:Q1, 7:Q2, 8:Q2
    expect(result.annual.targets).toBe(2); // 7:year 3, 8:year 3
    expect(quarterly.getOrCreateDraft).not.toHaveBeenCalled();
    expect(quarterly.freezeReport).not.toHaveBeenCalled();
    expect(annual.getOrCreateDraft).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining('[dry-run] quarterly section=7 2026 Q1'),
    );
  });

  it('creates one report per section and period, refreshing each', async () => {
    const { deps, quarterly, annual } = setup();

    await runRegeneration(deps, parseRegenerateOptions(['--apply']));

    expect(quarterly.getOrCreateDraft.mock.calls).toEqual([
      [7, 2026, 1],
      [7, 2026, 2],
      [8, 2026, 2],
    ]);
    expect(quarterly.refreshDraft).toHaveBeenCalledTimes(3);
    expect(annual.getOrCreateDraft.mock.calls).toEqual([
      [7, 3],
      [8, 3],
    ]);
  });

  it('freezes only the periods past the grace period', async () => {
    const { deps, quarterly, annual } = setup();

    const result = await runRegeneration(
      deps,
      parseRegenerateOptions(['--apply']),
    );

    expect(quarterly.freezeReport).toHaveBeenCalledTimes(1);
    expect(quarterly.freezeReport).toHaveBeenCalledWith(7 * 100 + 2026 + 1);
    expect(annual.freezeReport).not.toHaveBeenCalled();
    expect(result.quarterly.frozen).toBe(1);
  });

  it('--section narrows the monthly reports read', async () => {
    const { deps, prisma } = setup();

    await runRegeneration(deps, parseRegenerateOptions(['--section', '8']));

    expect(prisma.monthly_reports.findMany.mock.calls[0][0].where).toEqual({
      status: 'submitted',
      club_enrollment: { club_section_id: 8 },
    });
  });

  it('keeps going when one report fails and counts it', async () => {
    const { deps, quarterly } = setup();
    quarterly.getOrCreateDraft.mockRejectedValueOnce(new Error('boom'));

    const result = await runRegeneration(
      deps,
      parseRegenerateOptions(['--apply']),
    );

    expect(result.quarterly.failed).toBe(1);
    expect(result.quarterly.created).toBe(2);
  });
});
