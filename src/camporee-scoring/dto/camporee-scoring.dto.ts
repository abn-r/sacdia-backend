import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { MaxLengthIfString } from '../../common/validation/max-length-if-string.decorator';

export type CamporeeScopeType = 'local' | 'union';
export type CamporeeJudgeRole = 'primary' | 'assistant';
export type CamporeeScoreSource =
  'judge_primary' | 'manual_lf' | 'admin_override';
export type CamporeeScoreStatus = 'scored' | 'no_show';
export type CamporeeJudgeStatus = 'active' | 'inactive';
export type CamporeeJudgeEligibilityReason =
  'adult' | 'pastor_role' | 'invested_master_guide';

export class CamporeeRubricItemDto {
  @ApiProperty({ example: 'Técnica' })
  @IsString()
  @MaxLengthIfString(120)
  declare title: string;

  @ApiPropertyOptional({ example: 'Ejecución correcta del procedimiento.' })
  @IsOptional()
  @IsString()
  declare description?: string;

  @ApiProperty({ example: 30 })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  declare max_points: number;

  @ApiPropertyOptional({ example: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  declare display_order?: number;
}

export class ReplaceCamporeeEventRubricsDto {
  @ApiProperty({ example: true })
  @IsBoolean()
  declare scoring_enabled: boolean;

  @ApiProperty({ type: [CamporeeRubricItemDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CamporeeRubricItemDto)
  declare items: CamporeeRubricItemDto[];
}

export class AddCamporeeJudgeDto {
  @ApiProperty({ example: '0d8901fd-8c8f-4c1c-bd8a-d7c9b51f7777' })
  @IsUUID()
  declare user_id: string;

  @ApiPropertyOptional({ example: 'Juez externo para nudos.' })
  @IsOptional()
  @IsString()
  declare notes?: string;
}

export class UpdateCamporeeJudgeDto {
  @ApiPropertyOptional({ example: 'Disponible para eventos técnicos.' })
  @IsOptional()
  @IsString()
  declare notes?: string | null;

  @ApiPropertyOptional({ enum: ['active', 'inactive'] })
  @IsOptional()
  @IsIn(['active', 'inactive'])
  declare status?: CamporeeJudgeStatus;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  declare active?: boolean;
}

export class AssignCamporeeEventJudgeDto {
  @ApiProperty({ example: '0d8901fd-8c8f-4c1c-bd8a-d7c9b51f7777' })
  @IsUUID()
  declare camporee_judge_id: string;

  @ApiPropertyOptional({ example: 42 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  declare camporee_club_id?: number;

  @ApiProperty({ example: 10 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  declare club_section_id: number;

  @ApiProperty({ enum: ['primary', 'assistant'] })
  @IsIn(['primary', 'assistant'])
  declare judge_role: CamporeeJudgeRole;
}

export class UpdateCamporeeEventJudgeAssignmentDto {
  @ApiPropertyOptional({ enum: ['primary', 'assistant'] })
  @IsOptional()
  @IsIn(['primary', 'assistant'])
  declare judge_role?: CamporeeJudgeRole;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  declare active?: boolean;
}

export class SubmitCamporeeEventScoreItemDto {
  @ApiProperty({ example: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  declare camporee_event_rubric_id: number;

  @ApiProperty({ example: 27.5 })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  declare awarded_points: number;

  @ApiPropertyOptional({ example: 'Perdió puntos por tiempo.' })
  @IsOptional()
  @IsString()
  declare notes?: string;
}

export class SubmitCamporeeEventScoreDto {
  @ApiPropertyOptional({
    enum: ['judge_primary', 'manual_lf', 'admin_override'],
    description:
      'Intención no confiable del cliente. El backend deriva la fuente efectiva desde asignación, rol y scope.',
  })
  @IsOptional()
  @IsIn(['judge_primary', 'manual_lf', 'admin_override'])
  declare source?: CamporeeScoreSource;

  @ApiPropertyOptional({
    example: 'Carga oficial por rúbrica.',
    description:
      'Comentario global. Es obligatorio y no vacío cuando se reemplaza un resultado activo mediante override.',
  })
  @IsOptional()
  @IsString()
  declare notes?: string;

  @ApiPropertyOptional({
    example: false,
    description:
      'Marca que el club/sección no se presentó. Si es true, items debe enviarse como arreglo vacío y el backend aplica el mínimo del evento si existe.',
  })
  @IsOptional()
  @IsBoolean()
  declare no_show?: boolean;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'ID del resultado activo que se espera reemplazar. Es obligatorio para overrides manuales cuando ya existe un resultado activo.',
  })
  @IsOptional()
  @IsUUID()
  declare expected_active_result_id?: string;

  @ApiProperty({ type: [SubmitCamporeeEventScoreItemDto] })
  @IsArray()
  @ValidateIf((dto: SubmitCamporeeEventScoreDto) => !dto.no_show)
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => SubmitCamporeeEventScoreItemDto)
  declare items: SubmitCamporeeEventScoreItemDto[];
}

export type CamporeeEventRubricResponseDto = {
  camporee_event_rubric_id: number;
  camporee_event_id: number;
  title: string;
  description: string | null;
  max_points: number;
  display_order: number;
  active: boolean;
};

export type CamporeeJudgeResponseDto = {
  camporee_judge_id: string;
  user_id: string;
  name: string | null;
  full_name: string | null;
  email: string | null;
  notes: string | null;
  user_image: string | null;
  status: string;
  active: boolean;
  /**
   * Sections the judge currently belongs to: they cannot be the primary judge
   * of any of them. Only on the list of judges.
   */
  own_section_ids?: number[];
};

export type CamporeeJudgeCandidateResponseDto = {
  user_id: string;
  email: string | null;
  name: string | null;
  paternal_last_name: string | null;
  maternal_last_name: string | null;
  full_name: string;
  user_image: string | null;
  active: boolean;
  access_app: boolean;
  access_panel: boolean;
  union: { union_id: number; name: string } | null;
  local_field: {
    local_field_id: number;
    union_id: number | null;
    name: string;
  } | null;
  roles: string[];
  camporee_judge_eligible: boolean;
  camporee_judge_eligibility_reasons: CamporeeJudgeEligibilityReason[];
};

export type CamporeeEventJudgeAssignmentResponseDto = {
  camporee_event_judge_assignment_id: string;
  camporee_event_id: number;
  camporee_judge_id: string;
  camporee_club_id: number | null;
  club_section_id: number;
  judge_role: CamporeeJudgeRole;
  active: boolean;
};

export type CamporeeEventSectionResultResponseDto = {
  camporee_event_section_result_id: string;
  camporee_event_id: number;
  camporee_club_id: number | null;
  club_section_id: number;
  source_submission_id: string;
  score_status: CamporeeScoreStatus;
  is_no_show: boolean;
  total_awarded_points: number;
  total_max_points: number;
  percentage: number;
  active: boolean;
};

export type CamporeeEventScoreReceiptResponseDto =
  CamporeeEventSectionResultResponseDto & {
    camporee_event_score_submission_id: string;
    raw_awarded_points: number;
    minimum_adjustment_points: number;
    submitted_by: string;
    submitted_at: Date;
    finalized_by: string;
    finalized_at: Date;
    notes: string | null;
    items: Array<{
      camporee_event_rubric_id: number;
      awarded_points: number;
      notes: string | null;
    }>;
  };

export type CamporeeOfficialScoreResponseDto = {
  camporee_event_section_result_id: string;
  score_status: CamporeeScoreStatus;
  is_no_show: boolean;
  total_awarded_points: number;
  total_max_points: number;
  raw_awarded_points: number;
  minimum_adjustment_points: number;
  notes: string | null;
  submitted_at: Date;
  evaluator_name: string;
  items: Array<{
    camporee_event_rubric_id: number;
    title: string;
    awarded_points: number;
    max_points: number;
    /** Judge comment on this rubric line, if any. */
    notes: string | null;
  }>;
};

export type CamporeeLeaderboardRowDto = {
  /** Position in the visible ranking; null in the `own` view. */
  rank: number | null;
  camporee_club_id: number | null;
  club_section_id: number;
  club_name: string | null;
  section_name: string | null;
  total_awarded_points: number;
  total_max_points: number;
  /** Distinct scoring-enabled events this section has an active result on. */
  scored_events_count: number;
  percentage: number;
};

export type CamporeeLeaderboardResponseDto = {
  scope: { type: CamporeeScopeType; camporeeId: number };
  /**
   * `full`: every enrolled section with its position (administrative roles).
   * `district`: a pastor's districts (plus own sections), ranked among
   * themselves.
   * `own`: only the caller's own sections, without positions (club roles).
   */
  visibility: 'full' | 'district' | 'own';
  rows: CamporeeLeaderboardRowDto[];
};

export type CamporeeScoreBreakdownEventDto = {
  camporee_event_id: number;
  title: string;
  max_points: number;
  day_number: number;
  starts_at: string | null;
};

/** One section's official result on one event (same shape as the official score). */
export type CamporeeScoreBreakdownResultDto =
  CamporeeOfficialScoreResponseDto & {
    camporee_event_id: number;
  };

export type CamporeeScoreBreakdownSectionDto = CamporeeLeaderboardRowDto & {
  results: CamporeeScoreBreakdownResultDto[];
};

/**
 * Points per section and per event, with the judge comments. Same visibility
 * rules as the leaderboard: `full` (administrative roles), `district`
 * (pastor's districts + own sections), `own` (club roles: own sections only,
 * no position).
 */
export type CamporeeScoreBreakdownResponseDto = {
  scope: { type: CamporeeScopeType; camporeeId: number };
  visibility: CamporeeLeaderboardResponseDto['visibility'];
  /** Active scoring-enabled events, in agenda order. */
  events: CamporeeScoreBreakdownEventDto[];
  /** Visible sections, in leaderboard order. */
  sections: CamporeeScoreBreakdownSectionDto[];
};
