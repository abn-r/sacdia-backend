import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';

/**
 * Members that count toward a section's average: scored, operational
 * enrollments. The section composite and its composition share it.
 */
export const MEMBER_AGG_WHERE = {
  composite_score_pct: { not: null },
  enrollment: { record_kind: 'OPERATIONAL' },
} satisfies Prisma.EnrollmentRankingWhereInput;

export interface SectionAggregateResult {
  composite_score_pct: number | null;
  active_enrollment_count: number;
}

@Injectable()
export class SectionAggregationService {
  constructor(private readonly prisma: PrismaService) {}

  async aggregate(
    sectionId: number,
    ecclesiasticalYearId: number,
  ): Promise<SectionAggregateResult> {
    const rows = await this.prisma.enrollmentRanking.findMany({
      where: {
        club_section_id: sectionId,
        ecclesiastical_year_id: ecclesiasticalYearId,
        ...MEMBER_AGG_WHERE,
      },
      select: { composite_score_pct: true },
    });

    if (rows.length === 0) {
      return { composite_score_pct: null, active_enrollment_count: 0 };
    }

    const sum = rows.reduce((acc, r) => acc + Number(r.composite_score_pct), 0);
    const avg = sum / rows.length;
    return {
      composite_score_pct: Math.min(Math.max(avg, 0), 100),
      active_enrollment_count: rows.length,
    };
  }
}
