import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Min,
  ValidateIf,
} from 'class-validator';
import { MaxLengthIfString } from '../../common/validation/max-length-if-string.decorator';
import { ReviewReasonWhen } from '../../common/validation/review-reason.decorator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export enum EvaluateSectionDecision {
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
}

export class EvaluateSectionDto {
  @ApiPropertyOptional({
    enum: EvaluateSectionDecision,
    default: EvaluateSectionDecision.APPROVED,
    description:
      'APPROVED validates the section (default); REJECTED returns it to the club with 0 points.',
  })
  @IsOptional()
  @IsEnum(EvaluateSectionDecision)
  decision?: EvaluateSectionDecision;

  @ApiPropertyOptional({
    description:
      'Puntos obtenidos por la sección. Obligatorio cuando la decisión es APPROVED; se ignora al rechazar.',
    example: 85,
    minimum: 0,
  })
  @ValidateIf((dto: EvaluateSectionDto) => dto.decision !== 'REJECTED')
  @IsInt()
  @Min(0)
  earned_points?: number;

  @ApiPropertyOptional({
    description:
      'Motivo del rechazo. Obligatorio (5 a 500 caracteres) cuando la decisión es REJECTED.',
    example: 'La evidencia no corresponde al apartado',
    minLength: 5,
    maxLength: 500,
  })
  @ReviewReasonWhen<EvaluateSectionDto>(
    (dto) => dto.decision === EvaluateSectionDecision.REJECTED,
  )
  reason?: string;

  @ApiPropertyOptional({
    description: 'Notas del evaluador sobre esta sección',
    example: 'Documentación completa y bien organizada',
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @MaxLengthIfString(500)
  notes?: string;
}
