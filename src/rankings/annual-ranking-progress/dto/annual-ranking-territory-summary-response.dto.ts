import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** Evaluated sections per tier slug (`ranking_tiers.slug`), plus `none`. */
export type AnnualRankingTierCounts = Record<string, number> & { none: number };

const BY_TIER_SCHEMA = {
  type: 'object',
  nullable: true,
  additionalProperties: { type: 'number' },
  description:
    'Evaluated sections that have a snapshot, counted by the tier their snapshot points reach (live bands). Keys are the active tier slugs plus `none` (below every tier). `evaluated_count` minus the sum is the evaluated sections still without a snapshot. Null when the year has no snapshot yet.',
  example: { diamante: 1, oro: 3, plata: 2, bronce: 0, none: 1 },
} as const;

export class AnnualRankingTerritorySummaryRowDto {
  @ApiProperty({
    description: 'Division, union or local field id',
    example: 12,
  })
  id!: number;

  @ApiProperty({ example: 'Asociación del Golfo' })
  name!: string;

  @ApiProperty({
    description:
      'Distinct active clubs with at least one active section (of `club_type_id` when given) in this child',
    example: 8,
  })
  clubs_count!: number;

  @ApiProperty({
    description:
      'True when an annual ranking config applies to the child for the year (own or inherited from its union; for a union or division, any of its local fields). With `club_type_id`, only configs of that type count.',
    example: true,
  })
  configured!: boolean;

  @ApiProperty({
    description:
      'Distinct clubs of this child with at least one section whose snapshot points reach the gold tier ("oro") or better, using the live tier bands. Null when no annual-progress snapshot exists yet for the year or the gold tier is inactive.',
    example: 3,
    nullable: true,
    type: Number,
  })
  gold_or_better_count!: number | null;

  @ApiProperty({
    description:
      'ISO timestamp of the oldest annual-progress snapshot behind this row (nightly job). Null when the child has no snapshot rows.',
    example: '2026-11-26T02:05:11.000Z',
    nullable: true,
    type: String,
  })
  progress_calculated_at!: string | null;

  @ApiProperty({ description: 'Active local fields in this child', example: 4 })
  fields_count!: number;

  @ApiProperty({
    description:
      'Active local fields with an effective config (own, or inherited from their union)',
    example: 3,
  })
  configured_fields_count!: number;

  @ApiProperty({
    description:
      'With `club_type_id`: active sections of that type in active clubs. Without it: equals `clubs_count`.',
    example: 9,
  })
  sections_count!: number;

  @ApiProperty({
    description:
      'Enrollments with the general row in club_annual_rankings for the year (the leaderboard rule)',
    example: 6,
  })
  evaluated_count!: number;

  @ApiProperty({
    description: '`sections_count` minus `evaluated_count`, never below 0',
    example: 3,
  })
  without_evaluated_folder_count!: number;

  @ApiProperty(BY_TIER_SCHEMA)
  by_tier!: AnnualRankingTierCounts | null;

  @ApiProperty({
    enum: ['division', 'union', 'local_field'],
    description: 'Level of this row',
  })
  level!: 'division' | 'union' | 'local_field';

  @ApiPropertyOptional({
    type: () => AnnualRankingTerritorySummaryRowDto,
    isArray: true,
    description: 'Only with `scope=all`: the unions of this division',
  })
  children?: AnnualRankingTerritorySummaryRowDto[];
}

export class AnnualRankingCloseToNextDto {
  @ApiProperty({ example: 17 })
  club_id!: number;

  @ApiProperty({ example: 'Orión' })
  club_name!: string;

  @ApiProperty({ example: 42 })
  club_section_id!: number;

  @ApiProperty({ example: 31 })
  local_field_id!: number;

  @ApiProperty({ example: 'Asociación del Golfo' })
  local_field_name!: string;

  @ApiProperty({ description: 'Slug of the next tier', example: 'oro' })
  next_tier_slug!: string;

  @ApiProperty({
    description: 'Snapshot points still missing to reach the next tier',
    example: 12,
  })
  points_to_reach!: number;
}

export class AnnualRankingTerritorySummaryParentDto {
  @ApiProperty({ enum: ['all', 'division', 'union', 'local_field'] })
  level!: 'all' | 'division' | 'union' | 'local_field';

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Null for `all`',
    example: 3,
  })
  id!: number | null;

  @ApiProperty({ description: 'Empty for `all`', example: 'Unión del Golfo' })
  name!: string;

  @ApiProperty({ example: 4 })
  fields_count!: number;

  @ApiProperty({ example: 3 })
  configured_fields_count!: number;

  @ApiProperty({ example: 9 })
  sections_count!: number;

  @ApiProperty({ example: 6 })
  evaluated_count!: number;

  @ApiProperty({ example: 3 })
  without_evaluated_folder_count!: number;

  @ApiProperty(BY_TIER_SCHEMA)
  by_tier!: AnnualRankingTierCounts | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Oldest snapshot behind the parent',
    example: '2026-11-26T02:05:11.000Z',
  })
  progress_calculated_at!: string | null;

  @ApiProperty({
    type: () => AnnualRankingCloseToNextDto,
    isArray: true,
    description:
      'At most 5 evaluated sections with a snapshot, fewest points to their next tier first',
  })
  close_to_next!: AnnualRankingCloseToNextDto[];
}

export class AnnualRankingTerritorySummaryResponseDto {
  @ApiProperty({ example: 'success' })
  status!: 'success';

  @ApiProperty({
    type: () => AnnualRankingTerritorySummaryRowDto,
    isArray: true,
  })
  data!: AnnualRankingTerritorySummaryRowDto[];

  @ApiProperty({ type: () => AnnualRankingTerritorySummaryParentDto })
  parent!: AnnualRankingTerritorySummaryParentDto;
}
