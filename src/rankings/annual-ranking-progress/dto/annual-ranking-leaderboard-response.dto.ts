import type {
  AnnualRankingProgressAxisDto,
  AnnualRankingProgressComponentDto,
  AnnualRankingProgressTierDto,
} from './annual-ranking-progress-response.dto';

export interface AnnualRankingLeaderboardRowDto {
  rank_position: number;
  club_enrollment_id: string;
  /** Section of the enrollment; the admin opens its breakdown with it. */
  club_section_id: number;
  club_id: number;
  club_name: string;
  club_type_id: number;
  ecclesiastical_year_id: number;
  local_field_id: number | null;
  current_points: number;
  max_points: number;
  progress_percentage: number;
  current_tier: AnnualRankingProgressTierDto | null;
  next_tier: AnnualRankingProgressTierDto | null;
  axes: AnnualRankingProgressAxisDto[];
  components: AnnualRankingProgressComponentDto[];
}

/** A section of the population with no evaluated folder for the year. */
export interface AnnualRankingWithoutEvaluatedFolderDto {
  club_id: number;
  club_name: string;
  club_section_id: number;
  /** Null when the section has no enrollment for the year. */
  club_enrollment_id: string | null;
  /** `annual_folders.status` (open, submitted, under_evaluation...); null without folder. */
  folder_status: string | null;
}

export interface AnnualRankingLeaderboardResponseDto {
  data: AnnualRankingLeaderboardRowDto[];
  total: number;
  without_evaluated_folder: AnnualRankingWithoutEvaluatedFolderDto[];
}
