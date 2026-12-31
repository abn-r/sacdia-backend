import { Injectable, Inject } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { ZonedBusinessTimeService } from '../clock/zoned-business-time.service';
import {
  AppBadRequestException,
  AppConflictException,
  AppNotFoundException,
} from '../errors/app.exception';
import { ErrorCode } from '../errors/error-codes';
import { CLOCK, type Clock } from '../clock/clock';
import {
  forgetReferenceData,
  rememberReference,
} from '../reference-data/reference-memory';
import type { CanonicalGeographicIanaTimezone } from '../timezone/canonical-geographic-iana-timezone';

/**
 * Institutional timezone for the ecclesiastical-year calendar.
 * All date comparisons against the `ecclesiastical_years` table use
 * America/Mexico_City per the spec (§4.1).
 */
export const ECCLESIASTICAL_YEAR_TIMEZONE =
  'America/Mexico_City' as CanonicalGeographicIanaTimezone;

/** How long a resolved current year is reused in-process. */
export const CURRENT_YEAR_CACHE_TTL_MS = 30_000;

export type EcclesiasticalYear = {
  year_id: number;
  start_date: Date;
  end_date: Date;
  active: boolean;
  modified_at: Date | null;
};

/**
 * Human label for an ecclesiastical year: "2025-2026" when it spans two
 * calendar years, "2026" for a calendar year (Jan → Dec).
 *
 * `@db.Date` columns arrive as UTC midnight, so the UTC year is read to keep
 * the server timezone from shifting Jan 1 into the previous year.
 */
export function ecclesiasticalYearName(year: {
  start_date: Date;
  end_date?: Date | null;
}): string {
  const startYear = year.start_date.getUTCFullYear();
  const endYear = year.end_date?.getUTCFullYear() ?? startYear;
  return startYear !== endYear ? `${startYear}-${endYear}` : `${startYear}`;
}

/**
 * The month that contains `end_date`: its monthly report is delivered by the
 * year-end closing (not by the monthly cut), and its Member of the month and
 * finance period are closed by it too.
 */
export function closingMonthOf(year: { end_date: Date }): {
  year: number;
  month: number;
} {
  return {
    year: year.end_date.getUTCFullYear(),
    month: year.end_date.getUTCMonth() + 1,
  };
}

export function ecclesiasticalCalendarRevision(
  year: Pick<
    EcclesiasticalYear,
    'year_id' | 'start_date' | 'end_date' | 'modified_at'
  >,
): string {
  const ymd = (value: Date) => value.toISOString().slice(0, 10);
  return `${year.year_id}:${ymd(year.start_date)}:${ymd(year.end_date)}:${year.modified_at?.toISOString() ?? ''}`;
}

/**
 * Shared service for resolving the current ecclesiastical (church) year.
 *
 * Date comparisons are performed in the institutional timezone
 * (`America/Mexico_City`) to correctly handle midnight boundaries and
 * daylight-saving transitions. This mirrors the DB column semantics
 * (`@db.Date` → no time zone stored).
 *
 * Registered in CommonModule (@Global) so every feature module can inject it
 * without importing CommonModule explicitly.
 *
 * The resolved year is memoized in-process per business date for
 * `CURRENT_YEAR_CACHE_TTL_MS`. Authorization resolves it on every guarded
 * request (it feeds the auth-context calendar revision), so without the memo
 * each request paid one DB round trip per guard pass just for this lookup.
 * Year rows change only through rare admin writes, which call
 * `invalidateCurrentYearCache()`; other instances converge within the TTL.
 */
@Injectable()
export class EcclesiasticalYearService {
  private currentYearCache: {
    businessDate: string;
    expiresAt: number;
    value: Promise<EcclesiasticalYear>;
  } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly zonedBusinessTime: ZonedBusinessTimeService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /**
   * Returns the ecclesiastical year whose date range covers `at` in the
   * institutional timezone.
   *
   * @param at - The instant to check. Defaults to `this.clock.now()`.
   * @throws {AppNotFoundException} `CLASS_ACTIVE_YEAR_NOT_FOUND` when no row covers the date.
   * @throws {AppConflictException} `ECCLESIASTICAL_YEAR_AMBIGUOUS` when more than one row covers it.
   */
  async getCurrentYear(at?: Date): Promise<EcclesiasticalYear> {
    const instant = at ?? this.clock.now();
    const businessDate = this.zonedBusinessTime.businessDate(
      instant,
      ECCLESIASTICAL_YEAR_TIMEZONE,
    );

    const now = Date.now();
    const cached = this.currentYearCache;
    if (
      cached &&
      cached.businessDate === businessDate &&
      cached.expiresAt > now
    ) {
      return cached.value;
    }

    // Single-flight: concurrent callers for the same date share one query.
    const value = this.findYearCovering(businessDate);
    const entry = {
      businessDate,
      expiresAt: now + CURRENT_YEAR_CACHE_TTL_MS,
      value,
    };
    this.currentYearCache = entry;
    // Failures (no year / ambiguous / DB error) are never memoized.
    value.catch(() => {
      if (this.currentYearCache === entry) {
        this.currentYearCache = null;
      }
    });
    return value;
  }

  /**
   * `getCurrentYear` for readers that treat "no year" as an ordinary answer:
   * null when no row covers the date and, when several do, the one that starts
   * last. Shares the in-process memo.
   */
  async findCurrentYear(at?: Date): Promise<EcclesiasticalYear | null> {
    const instant = at ?? this.clock.now();
    try {
      return await this.getCurrentYear(instant);
    } catch (error) {
      if (error instanceof AppNotFoundException) return null;
      if (!(error instanceof AppConflictException)) throw error;
    }

    const today = new Date(
      this.zonedBusinessTime.businessDate(
        instant,
        ECCLESIASTICAL_YEAR_TIMEZONE,
      ),
    );
    return this.prisma.ecclesiastical_years.findFirst({
      where: { start_date: { lte: today }, end_date: { gte: today } },
      orderBy: { start_date: 'desc' },
      select: {
        year_id: true,
        start_date: true,
        end_date: true,
        active: true,
        modified_at: true,
      },
    });
  }

  /**
   * The year that follows `current`: the one with the earliest `start_date`
   * strictly after `current.end_date`.
   *
   * @throws {AppBadRequestException} `CLUB_DIRECTOR_PLAN_YEAR_INVALID` when no such year exists.
   */
  async getNextYear(current: EcclesiasticalYear): Promise<EcclesiasticalYear> {
    const next = await this.prisma.ecclesiastical_years.findFirst({
      where: { start_date: { gt: current.end_date } },
      orderBy: { start_date: 'asc' },
      select: {
        year_id: true,
        start_date: true,
        end_date: true,
        active: true,
        modified_at: true,
      },
    });
    if (!next) {
      throw new AppBadRequestException(
        ErrorCode.CLUB_DIRECTOR_PLAN_YEAR_INVALID,
      );
    }
    return next;
  }

  /**
   * The year whose `end_date` falls in `year`/`month` (its closing month), or
   * null when that month closes no year.
   */
  async findYearClosingInMonth(
    year: number,
    month: number,
  ): Promise<EcclesiasticalYear | null> {
    // Most months close no year. Wrapped so that answer is remembered too.
    const { closing } = await rememberReference(
      this.prisma,
      'years',
      `closing-in:${year}-${month}`,
      async () => ({
        closing: await this.prisma.ecclesiastical_years.findFirst({
          where: {
            end_date: {
              gte: new Date(Date.UTC(year, month - 1, 1)),
              lt: new Date(Date.UTC(year, month, 1)),
            },
          },
          orderBy: { end_date: 'asc' },
          select: {
            year_id: true,
            start_date: true,
            end_date: true,
            active: true,
            modified_at: true,
          },
        }),
      }),
    );
    return closing;
  }

  /** Drops the memoized current year (call after `ecclesiastical_years` writes). */
  invalidateCurrentYearCache(): void {
    this.currentYearCache = null;
    forgetReferenceData(this.prisma, 'years');
  }

  private async findYearCovering(
    businessDate: string,
  ): Promise<EcclesiasticalYear> {
    const dateParam = new Date(businessDate);

    const years = await this.prisma.ecclesiastical_years.findMany({
      where: {
        start_date: { lte: dateParam },
        end_date: { gte: dateParam },
      },
      select: {
        year_id: true,
        start_date: true,
        end_date: true,
        active: true,
        modified_at: true,
      },
    });

    if (years.length === 0) {
      throw new AppNotFoundException(ErrorCode.CLASS_ACTIVE_YEAR_NOT_FOUND);
    }

    if (years.length > 1) {
      throw new AppConflictException(ErrorCode.ECCLESIASTICAL_YEAR_AMBIGUOUS);
    }

    return years[0];
  }
}
