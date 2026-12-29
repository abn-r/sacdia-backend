import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

export interface FinanceMonthsStatus {
  /** Months (1..12) that were closed and had at least one movement before the closing. */
  monthsWithMovements: number[];
  /** Months (1..12) that were closed without any movement registered before the closing. */
  missedMonths: number[];
}

/**
 * Finance score: months in which the club registered at least one movement
 * before that month's automatic closing, over 12.
 *
 * A month counts when a `finance_period_closings` row exists with `closed_at`
 * set AND there is an active `finances` row of that year/month, created at or
 * before `closed_at`, in a section of the club. Movements created after the
 * closing (admin-only) do not count.
 */
@Injectable()
export class FinanceScoreService {
  constructor(private readonly prisma: PrismaService) {}

  async getMonthsStatus(
    clubId: number,
    year: number,
  ): Promise<FinanceMonthsStatus> {
    const byClub = await this.getMonthsStatusByClub([clubId], year);
    return byClub.get(clubId)!;
  }

  /**
   * Single source of truth for the rule, for many clubs in one query. Used by
   * the score, the ranking breakdown and the finance overview so they cannot
   * diverge. Every requested club has an entry, empty when nothing is closed.
   */
  async getMonthsStatusByClub(
    clubIds: number[],
    year: number,
  ): Promise<Map<number, FinanceMonthsStatus>> {
    if (clubIds.length === 0) return new Map();

    const rows = await this.prisma.$queryRaw<
      { club_id: number; month: number; has_movement: boolean }[]
    >`
      SELECT c.club_id, c.month,
             EXISTS (
               SELECT 1
               FROM finances f
               JOIN club_sections cs ON cs.club_section_id = f.club_section_id
               WHERE cs.main_club_id = c.club_id
                 AND f.active = true
                 AND f.year = c.year
                 AND f.month = c.month
                 AND f.created_at <= c.closed_at
             ) AS has_movement
      FROM finance_period_closings c
      WHERE c.club_id IN (${Prisma.join(clubIds)})
        AND c.year = ${year}
        AND c.closed_at IS NOT NULL
    `;

    const rowsByClub = new Map<number, typeof rows>(
      clubIds.map((id) => [id, []]),
    );
    for (const row of rows) rowsByClub.get(Number(row.club_id))?.push(row);

    return new Map(
      [...rowsByClub].map(([id, clubRows]) => [id, this.splitMonths(clubRows)]),
    );
  }

  private splitMonths(
    rows: { month: number; has_movement: boolean }[],
  ): FinanceMonthsStatus {
    const withMovements = new Set<number>();
    const missed = new Set<number>();
    for (const row of rows) {
      const month = Number(row.month);
      if (month < 1 || month > 12) continue;
      if (row.has_movement) {
        withMovements.add(month);
        missed.delete(month);
      } else if (!withMovements.has(month)) {
        missed.add(month);
      }
    }
    const asc = (a: number, b: number) => a - b;
    return {
      monthsWithMovements: [...withMovements].sort(asc),
      missedMonths: [...missed].sort(asc),
    };
  }

  async calc(clubId: number, year: number): Promise<number> {
    const { monthsWithMovements } = await this.getMonthsStatus(clubId, year);
    const score = Math.min((monthsWithMovements.length / 12) * 100, 100);
    return Number(score.toFixed(2));
  }
}
