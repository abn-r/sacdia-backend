import { IsIn } from 'class-validator';
import { ReviewReasonWhen } from '../../common/validation/review-reason.decorator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ReviewTransferRequestDto {
  @ApiProperty({
    description: 'Acción a tomar sobre la solicitud',
    enum: ['approved', 'rejected'],
    example: 'approved',
  })
  @IsIn(['approved', 'rejected'])
  declare action: 'approved' | 'rejected';

  @ApiPropertyOptional({
    description:
      'Comentario del revisor. Obligatorio (5 a 500 caracteres) si la acción es rejected.',
    minLength: 5,
    maxLength: 500,
    example: 'Aprobado, bienvenido al nuevo club',
  })
  @ReviewReasonWhen<ReviewTransferRequestDto>(
    (dto) => dto.action === 'rejected',
  )
  comment?: string;
}
