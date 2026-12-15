import 'dotenv/config';

import type { AnnualReportsService } from '../src/annual-reports/annual-reports.service';
import type { QuarterlyReportsService } from '../src/quarterly-reports/quarterly-reports.service';
import {
  ecclesiasticalQuarterOf,
  ecclesiasticalQuarterPeriod,
  ecclesiasticalYearPeriod,
  isPastGrace,
  reportsToday,
} from '../src/reports/periodic-report-period';

/**
 * One-off after migration 20261207120000_periodic_reports_per_section, which
 * deletes every quarterly and annual report (they were one per club and cannot
 * be split per section). For every section and every quarter / ecclesiastical
 * year with SUBMITTED monthly reports it creates the report through the
 * services (`getOrCreateDraft` + `refreshDraft`) and freezes the ones whose
 * period ended more than the grace period ago (`freezeReport`).
 *
 * Dry-run by default: nothing is written without `--apply`. Idempotent: a
 * report that already exists is refreshed (draft) or left alone (finalized).
 */

export type RegenerateOptions = {
  apply: boolean;
  dryRun: boolean;
  /** Only this section (default: every section). */
  sectionId?: number;
};

export type RegenerateResult = {
  quarterly: {
    targets: number;
    created: number;
    frozen: number;
    failed: number;
  };
  annual: { targets: number; created: number; frozen: number; failed: number };
};

export type RegenerateLogger = {
  info: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
};

export type RegenerateDependencies = {
  prisma: {
    monthly_reports: {
      findMany: (args: {
        where: Record<string, unknown>;
        select: Record<string, unknown>;
      }) => Promise<
        Array<{
          year: number;
          month: number;
          club_enrollment: { club_section_id: number } | null;
        }>
      >;
    };
    ecclesiastical_years: {
      findMany: (
        args: Record<string, unknown>,
      ) => Promise<
        Array<{ year_id: number; start_date: Date; end_date: Date }>
      >;
    };
  };
  quarterly: Pick<
    QuarterlyReportsService,
    'getOrCreateDraft' | 'refreshDraft' | 'freezeReport'
  >;
  annual: Pick<
    AnnualReportsService,
    'getOrCreateDraft' | 'refreshDraft' | 'freezeReport'
  >;
  graceDays: number;
  /** Today in the project time zone (UTC midnight). Defaults to now. */
  today?: Date;
  logger?: RegenerateLogger;
};

export class RegenerateUsageError extends Error {
  constructor() {
    super('REGENERATE_USAGE');
  }
}

export function parseRegenerateOptions(args: string[]): RegenerateOptions {
  let apply = false;
  let dryRun = true;
  let sectionId: number | undefined;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--apply') {
      if (apply || !dryRun) throw new RegenerateUsageError();
      apply = true;
      dryRun = false;
      continue;
    }
    if (argument === '--dry-run') {
      if (apply) throw new RegenerateUsageError();
      dryRun = true;
      continue;
    }
    if (argument === '--section') {
      const value = args[++index];
      if (!value || !/^\d+$/.test(value) || Number(value) < 1) {
        throw new RegenerateUsageError();
      }
      sectionId = Number(value);
      continue;
    }
    throw new RegenerateUsageError();
  }

  return { apply, dryRun, sectionId };
}

export function printUsage(): void {
  console.log(`
Usage:
  pnpm reports:regenerate-periodic -- --dry-run [--section <club_section_id>]
  pnpm reports:regenerate-periodic -- --apply [--section <club_section_id>]

Options:
  --dry-run        List the reports that would be created (default).
  --apply          Create the reports and freeze the ones past the grace period; required for any writes.
  --section ID     Only this club section.
  --help           Show this help.

Safety:
  - The script never writes unless --apply is explicit.
  - Run it once per Neon branch, after applying migration 20261207120000_periodic_reports_per_section.
`);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown_error';
}

const emptyCounts = () => ({ targets: 0, created: 0, frozen: 0, failed: 0 });

export async function runRegeneration(
  dependencies: RegenerateDependencies,
  options: RegenerateOptions,
): Promise<RegenerateResult> {
  if (!options.dryRun && !options.apply) throw new RegenerateUsageError();

  const logger = dependencies.logger ?? console;
  const today = dependencies.today ?? reportsToday();
  const result: RegenerateResult = {
    quarterly: emptyCounts(),
    annual: emptyCounts(),
  };

  const submitted = await dependencies.prisma.monthly_reports.findMany({
    where: {
      status: 'submitted',
      ...(options.sectionId !== undefined && {
        club_enrollment: { club_section_id: options.sectionId },
      }),
    },
    select: {
      year: true,
      month: true,
      club_enrollment: { select: { club_section_id: true } },
    },
  });
  const years = await dependencies.prisma.ecclesiastical_years.findMany({
    orderBy: { start_date: 'asc' },
    select: { year_id: true, start_date: true, end_date: true },
  });

  const quarterTargets = new Map<
    string,
    {
      sectionId: number;
      year: (typeof years)[number];
      quarter: number;
    }
  >();
  const annualTargets = new Map<
    string,
    { sectionId: number; yearId: number; endDate: Date }
  >();
  const yearsByMonth = new Map<string, (typeof years)[number]>();
  for (const year of years) {
    for (const { year: y, month } of ecclesiasticalYearPeriod(year).months) {
      yearsByMonth.set(`${y}-${month}`, year);
    }
  }

  for (const report of submitted) {
    const sectionId = report.club_enrollment?.club_section_id;
    if (sectionId == null) continue;
    const eccYear = yearsByMonth.get(`${report.year}-${report.month}`);
    if (eccYear) {
      const quarter = ecclesiasticalQuarterOf(
        new Date(Date.UTC(report.year, report.month - 1, 1)),
        eccYear,
      );
      if (quarter) {
        quarterTargets.set(`${sectionId}:${eccYear.year_id}:${quarter}`, {
          sectionId,
          year: eccYear,
          quarter,
        });
      }
      annualTargets.set(`${sectionId}:${eccYear.year_id}`, {
        sectionId,
        yearId: eccYear.year_id,
        endDate: eccYear.end_date,
      });
    }
  }

  const byOrder = <T extends { sectionId: number }>(a: T, b: T) =>
    a.sectionId - b.sectionId;

  for (const target of [...quarterTargets.values()].sort(
    (a, b) =>
      byOrder(a, b) ||
      a.year.start_date.getTime() - b.year.start_date.getTime() ||
      a.quarter - b.quarter,
  )) {
    result.quarterly.targets += 1;
    const label = `quarterly section=${target.sectionId} year=${target.year.year_id} Q${target.quarter}`;
    const { endDate } = ecclesiasticalQuarterPeriod(
      target.year,
      target.quarter,
    );
    const freeze = isPastGrace(endDate, today, dependencies.graceDays);
    if (options.dryRun) {
      logger.info(
        `[dry-run] ${label} would be created${freeze ? ' and frozen' : ''}`,
      );
      continue;
    }
    try {
      const report = await dependencies.quarterly.getOrCreateDraft(
        target.sectionId,
        target.year.year_id,
        target.quarter,
      );
      result.quarterly.created += 1;
      await dependencies.quarterly.refreshDraft(report.quarterly_report_id);
      if (
        freeze &&
        (await dependencies.quarterly.freezeReport(report.quarterly_report_id))
      ) {
        result.quarterly.frozen += 1;
      }
      logger.info(`${label} done${freeze ? ' (frozen)' : ''}`);
    } catch (error) {
      result.quarterly.failed += 1;
      logger.error(`failed ${label}`, errorMessage(error));
    }
  }

  for (const target of [...annualTargets.values()].sort(
    (a, b) => byOrder(a, b) || a.yearId - b.yearId,
  )) {
    result.annual.targets += 1;
    const label = `annual section=${target.sectionId} ecclesiastical_year=${target.yearId}`;
    const freeze = isPastGrace(target.endDate, today, dependencies.graceDays);
    if (options.dryRun) {
      logger.info(
        `[dry-run] ${label} would be created${freeze ? ' and frozen' : ''}`,
      );
      continue;
    }
    try {
      const report = await dependencies.annual.getOrCreateDraft(
        target.sectionId,
        target.yearId,
      );
      result.annual.created += 1;
      await dependencies.annual.refreshDraft(report.annual_report_id);
      if (
        freeze &&
        (await dependencies.annual.freezeReport(report.annual_report_id))
      ) {
        result.annual.frozen += 1;
      }
      logger.info(`${label} done${freeze ? ' (frozen)' : ''}`);
    } catch (error) {
      result.annual.failed += 1;
      logger.error(`failed ${label}`, errorMessage(error));
    }
  }

  logger.info(
    `periodic reports regeneration summary mode=${options.apply ? 'apply' : 'dry-run'} ` +
      `quarterly targets=${result.quarterly.targets} created=${result.quarterly.created} frozen=${result.quarterly.frozen} failed=${result.quarterly.failed} ` +
      `annual targets=${result.annual.targets} created=${result.annual.created} frozen=${result.annual.frozen} failed=${result.annual.failed}`,
  );
  return result;
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  if (args.includes('--help') || args.includes('-h')) {
    printUsage();
    return;
  }

  const options = parseRegenerateOptions(args);

  // `require` (not `import()`): see majority-release-dry-run.ts (ts-node, CJS).
  const { NestFactory } =
    require('@nestjs/core') as typeof import('@nestjs/core');
  const { AppModule } =
    require('../src/app.module') as typeof import('../src/app.module');
  const { QuarterlyReportsService } =
    require('../src/quarterly-reports/quarterly-reports.service') as typeof import('../src/quarterly-reports/quarterly-reports.service');
  const { AnnualReportsService } =
    require('../src/annual-reports/annual-reports.service') as typeof import('../src/annual-reports/annual-reports.service');
  const { PeriodicReportDataService } =
    require('../src/reports/periodic-report-data.service') as typeof import('../src/reports/periodic-report-data.service');
  const { PrismaService } =
    require('../src/prisma/prisma.service') as typeof import('../src/prisma/prisma.service');
  // abortOnError: false so a bootstrap failure (invalid env, missing
  // provider) reaches the caller and is printed; with the logger off Nest
  // would otherwise exit(1) without saying why.
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: false,
    abortOnError: false,
  });
  try {
    await runRegeneration(
      {
        prisma: app.get(PrismaService),
        quarterly: app.get(QuarterlyReportsService, { strict: false }),
        annual: app.get(AnnualReportsService, { strict: false }),
        graceDays: await app
          .get(PeriodicReportDataService, { strict: false })
          .getFreezeGraceDays(),
      },
      options,
    );
  } finally {
    await app.close();
  }
}

if (process.argv[1]?.includes('regenerate-periodic-reports')) {
  void main().catch((error: unknown) => {
    console.error(
      `periodic reports regeneration aborted: ${errorMessage(error)}`,
    );
    // exit, not exitCode: a failed bootstrap leaves connections open and
    // the process would never end.
    process.exit(1);
  });
}
