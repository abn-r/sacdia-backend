import { IsEnum } from 'class-validator';
import { ReviewReasonWhen } from '../../common/validation/review-reason.decorator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { union_evaluation_decision_enum } from '@prisma/client';

export class ConfirmUnionDto {
  @ApiProperty({
    enum: union_evaluation_decision_enum,
    description: 'Union decision',
    example: union_evaluation_decision_enum.APPROVED,
  })
  @IsEnum(union_evaluation_decision_enum)
  declare decision: union_evaluation_decision_enum;

  @ApiPropertyOptional({
    description:
      'Confirmation note. Required (5 to 500 characters) when the decision is REJECTED_OVERRIDE.',
    example: 'Revisado y aprobado por la unión',
    minLength: 5,
    maxLength: 500,
  })
  @ReviewReasonWhen<ConfirmUnionDto>(
    (dto) => dto.decision === union_evaluation_decision_enum.REJECTED_OVERRIDE,
  )
  notes?: string;
}
