import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

export interface EvidenceCounts {
  validated: number;
  rejected: number;
  /** Not decided yet by the field (pending, submitted). */
  pending: number;
}

/**
 * Evidence component of the annual ranking: the share of the club's annual
 * folder sections that were validated among those decided (validated or
 * rejected) in the ecclesiastical year. A section the field validated counts
 * as validated even while the union has not confirmed it (`PREAPPROVED_LF`), and
 * so does one the year end closed after that (`CLOSED_YEAR` with
 * `lf_approved_at`). Sections still in review are left out, and so are those
 * closed unevaluated by the year end.
 */
@Injectable()
export class EvidenceScoreService {
  constructor(private readonly prisma: PrismaService) {}

  async calc(clubId: number, ecclesiasticalYearId: number): Promise<number> {
    const { validated, rejected } = await this.counts(
      clubId,
      ecclesiasticalYearId,
    );
    const denom = validated + rejected;
    if (denom === 0) return 0;
    const score = (validated / denom) * 100;
    return Number(score.toFixed(2));
  }

  /**
   * Section evaluations of the annual folders of every enrollment of the
   * club's sections in the year.
   */
  async counts(
    clubId: number,
    ecclesiasticalYearId: number,
  ): Promise<EvidenceCounts> {
    const rows = await this.prisma.$queryRaw<
      { validated: bigint; rejected: bigint; pending: bigint }[]
    >`
      SELECT
        COUNT(*) FILTER (
          WHERE e.status IN (
            'VALIDATED'::annual_folder_section_status_enum,
            'PREAPPROVED_LF'::annual_folder_section_status_enum
          )
          OR (
            e.status = 'CLOSED_YEAR'::annual_folder_section_status_enum
            AND e.lf_approved_at IS NOT NULL
          )
        )::bigint AS validated,
        COUNT(*) FILTER (WHERE e.status = 'REJECTED'::annual_folder_section_status_enum)::bigint  AS rejected,
        COUNT(*) FILTER (
          WHERE e.status IN (
            'PENDING'::annual_folder_section_status_enum,
            'SUBMITTED'::annual_folder_section_status_enum
          )
        )::bigint AS pending
      FROM annual_folder_section_evaluations e
      JOIN annual_folders f ON f.annual_folder_id = e.annual_folder_id
      JOIN club_enrollments ce ON ce.club_enrollment_id = f.club_enrollment_id
      JOIN club_sections cs ON cs.club_section_id = ce.club_section_id
      WHERE cs.main_club_id = ${clubId}
        AND ce.ecclesiastical_year_id = ${ecclesiasticalYearId}
    `;

    return {
      validated: Number(rows[0]?.validated ?? 0n),
      rejected: Number(rows[0]?.rejected ?? 0n),
      pending: Number(rows[0]?.pending ?? 0n),
    };
  }
}
