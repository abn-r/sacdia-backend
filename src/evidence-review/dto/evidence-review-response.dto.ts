import { ApiProperty } from '@nestjs/swagger';
import { RESOLVED_DECISION_KINDS } from './evidence-review-query.dto';

class IdNameDto {
  @ApiProperty() id!: number;
  @ApiProperty() name!: string;
}

class SummaryTabDto {
  @ApiProperty({ description: 'Pendientes en el alcance del actor' })
  pending!: number;

  @ApiProperty({
    description: 'Pendientes con 7 o más días desde `submitted_at`',
  })
  late!: number;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  oldest_submitted_at!: string | null;
}

class SummaryProposalsDto {
  @ApiProperty() pending!: number;
}

class SummaryClubOptionDto {
  @ApiProperty() id!: number;
  @ApiProperty() name!: string;
  @ApiProperty() local_field_id!: number;
  @ApiProperty({ type: [Number] }) club_type_ids!: number[];
}

class SummaryFiltersDto {
  @ApiProperty({ type: [IdNameDto] }) local_fields!: IdNameDto[];
  @ApiProperty({ type: [SummaryClubOptionDto] }) clubs!: SummaryClubOptionDto[];
}

export class EvidenceReviewSummaryDto {
  @ApiProperty({ type: SummaryTabDto }) honor!: SummaryTabDto;
  @ApiProperty({ type: SummaryTabDto }) class!: SummaryTabDto;

  @ApiProperty({
    type: SummaryProposalsDto,
    nullable: true,
    description: '`null` si el actor no es revisor de campo local.',
  })
  instructor_proposals!: SummaryProposalsDto | null;

  @ApiProperty({ type: SummaryFiltersDto }) filters!: SummaryFiltersDto;
}

export class EvidenceReviewSummaryResponseDto {
  @ApiProperty({ example: 'success' }) status!: string;
  @ApiProperty({ type: EvidenceReviewSummaryDto })
  data!: EvidenceReviewSummaryDto;
}

class ResolvedMemberDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
}

export class ResolvedDecisionDto {
  @ApiProperty({ enum: RESOLVED_DECISION_KINDS }) kind!: string;

  @ApiProperty({
    oneOf: [{ type: 'number' }, { type: 'string' }],
    description: 'user_honor_id, section_progress_id o uuid de la propuesta',
  })
  id!: number | string;

  @ApiProperty({ type: ResolvedMemberDto }) member!: ResolvedMemberDto;
  @ApiProperty({ type: IdNameDto, nullable: true }) club!: IdNameDto | null;
  @ApiProperty({ type: IdNameDto, nullable: true })
  club_type!: IdNameDto | null;
  @ApiProperty({ type: IdNameDto, nullable: true })
  local_field!: IdNameDto | null;

  @ApiProperty({
    description: 'Nombre de la especialidad, o «Clase · Módulo»',
  })
  what!: string;

  @ApiProperty({ type: Number, nullable: true }) honor_id!: number | null;
  @ApiProperty({ type: String, nullable: true }) honor_image!: string | null;
  @ApiProperty({ type: IdNameDto, nullable: true })
  honor_category!: IdNameDto | null;
  @ApiProperty({ type: Number, nullable: true }) class_id!: number | null;
  @ApiProperty({ type: String, nullable: true }) class_name!: string | null;
  @ApiProperty({ type: String, nullable: true })
  class_asset_code!: string | null;
  @ApiProperty({ type: String, nullable: true }) module_name!: string | null;

  @ApiProperty({ enum: ['APPROVED', 'REJECTED'] }) decision!: string;
  @ApiProperty({ type: String, format: 'date-time' }) decided_at!: string;
  @ApiProperty({ type: String, nullable: true })
  decided_by_name!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Motivo del rechazo; null en las aprobaciones',
  })
  reason!: string | null;
}

class ResolvedDecisionsPageDto {
  @ApiProperty({ type: [ResolvedDecisionDto] }) data!: ResolvedDecisionDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
}

export class ResolvedDecisionsResponseDto {
  @ApiProperty({ example: 'success' }) status!: string;
  @ApiProperty({ type: ResolvedDecisionsPageDto })
  data!: ResolvedDecisionsPageDto;
}
