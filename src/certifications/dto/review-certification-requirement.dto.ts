import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString } from 'class-validator';
import { MaxLengthIfString } from '../../common/validation/max-length-if-string.decorator';
import {
  REVIEW_REASON_MAX,
  REVIEW_REASON_MIN,
  ReviewReason,
} from '../../common/validation/review-reason.decorator';

export class ApproveCertificationRequirementDto {
  @ApiProperty({
    description:
      'Versión de bloqueo optimista de la inscripción (users_certifications.lock_version)',
    example: 0,
  })
  @IsInt()
  declare lock_version: number;

  @ApiPropertyOptional({
    description: 'Comentario opcional del revisor',
    maxLength: 2000,
  })
  @IsOptional()
  @IsString()
  @MaxLengthIfString(2000)
  comment?: string;
}

export class RequestCertificationRequirementChangesDto {
  @ApiProperty({
    description:
      'Versión de bloqueo optimista de la inscripción (users_certifications.lock_version)',
    example: 0,
  })
  @IsInt()
  declare lock_version: number;

  @ApiProperty({
    description: 'Comentario obligatorio explicando qué se debe corregir',
    minLength: REVIEW_REASON_MIN,
    maxLength: REVIEW_REASON_MAX,
  })
  @ReviewReason()
  declare comment: string;
}
