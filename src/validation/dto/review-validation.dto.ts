import { IsIn, IsString } from 'class-validator';
import { ReviewReasonWhen } from '../../common/validation/review-reason.decorator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ReviewValidationDto {
  @ApiProperty({
    description: 'Accion de revision',
    enum: ['approved', 'rejected'],
    example: 'approved',
  })
  @IsString()
  @IsIn(['approved', 'rejected'])
  declare action: 'approved' | 'rejected';

  @ApiPropertyOptional({
    description:
      'Comentario de la revision. Obligatorio (5 a 500 caracteres) si se rechaza.',
    minLength: 5,
    maxLength: 500,
    example: 'Falta evidencia del requisito 3',
  })
  @ReviewReasonWhen<ReviewValidationDto>((dto) => dto.action === 'rejected')
  comment?: string;
}
