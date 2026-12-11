import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AwardedCategoryDto } from '../../member-rankings/dto/member-ranking-response.dto';

export class SectionRankingResponseDto {
  @ApiProperty({ description: 'Club section ID (integer)' })
  club_section_id!: number;

  @ApiProperty({ description: 'Section name' })
  section_name!: string;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'Composite score percentage (avg of member composites)',
  })
  composite_score_pct!: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'Section rank position within its club (ASC, NULLs last)',
  })
  rank_position!: number | null;

  @ApiProperty({
    description: 'Number of active enrollments in this section for the year',
  })
  active_enrollment_count!: number;

  @ApiPropertyOptional({
    type: AwardedCategoryDto,
    nullable: true,
    description:
      'Award category assigned to this section (null = not yet wired at section level)',
  })
  awarded_category!: AwardedCategoryDto | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    format: 'date-time',
    description: 'ISO timestamp of last composite recalculation',
  })
  composite_calculated_at!: string | null;

  @ApiProperty({ description: 'Club of the section' })
  club_id!: number;

  @ApiProperty({ description: 'Club name' })
  club_name!: string;

  @ApiProperty({ description: 'Club type of the section' })
  club_type_id!: number;

  @ApiProperty({ description: 'Local field of the club' })
  local_field_id!: number;

  @ApiProperty({ description: 'Local field name' })
  local_field_name!: string;

  @ApiPropertyOptional({
    type: () => SectionRankingCompositionDto,
    nullable: true,
    description:
      'Average class, investiture and camporee percentages of the members counted in composite_score_pct. Null when no member counts.',
  })
  composition!: SectionRankingCompositionDto | null;

  static fromSectionRanking(row: any): SectionRankingResponseDto {
    const dto = new SectionRankingResponseDto();
    dto.club_section_id = row.club_section_id;
    dto.section_name = row.club_section?.club_types?.name ?? 'Unknown';
    dto.composite_score_pct =
      row.composite_score_pct !== null && row.composite_score_pct !== undefined
        ? Number(row.composite_score_pct)
        : null;
    dto.rank_position = row.rank_position ?? null;
    dto.active_enrollment_count = row.active_enrollment_count ?? 0;
    // Section-level award categories not yet wired (future roadmap item).
    dto.awarded_category = null;
    dto.composite_calculated_at =
      row.composite_calculated_at?.toISOString?.() ?? null;
    dto.club_id = row.club_id;
    dto.club_name = row.club?.name ?? '';
    dto.club_type_id = row.club_section?.club_type_id;
    dto.local_field_id = row.club?.local_field_id;
    dto.local_field_name = row.club?.local_fields?.name ?? '';
    dto.composition = null;
    return dto;
  }
}

export class SectionRankingCompositionDto {
  @ApiPropertyOptional({ type: Number, nullable: true })
  class_pct!: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  investiture_pct!: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  camporee_pct!: number | null;
}

export class SectionRankingSummaryDto {
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'Average composite_score_pct of the filtered sections',
  })
  avg_pct!: number | null;

  @ApiProperty({ description: 'Sections at 70% or more' })
  at_least_70!: number;

  @ApiProperty({ description: 'Sections from 50% to under 70%' })
  from_50_to_69!: number;

  @ApiProperty({ description: 'Sections under 50%' })
  below_50!: number;

  @ApiProperty({ description: 'Sections without composite_score_pct' })
  without_score!: number;
}

export class SectionRankingListResponseDto {
  @ApiProperty({ type: () => SectionRankingResponseDto, isArray: true })
  data!: SectionRankingResponseDto[];

  @ApiProperty()
  total!: number;

  @ApiProperty()
  page!: number;

  @ApiProperty()
  limit!: number;

  @ApiProperty({ type: () => SectionRankingSummaryDto })
  summary!: SectionRankingSummaryDto;
}
