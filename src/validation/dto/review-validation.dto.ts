import { Transform } from 'class-transformer';
import { IsIn, IsString } from 'class-validator';
import { ReviewReasonWhen } from '../../common/validation/review-reason.decorator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ReviewValidationDto {
  @ApiProperty({
    description:
      'Accion de revision. Se acepta en cualquier combinacion de mayusculas y minusculas; se normaliza a minusculas.',
    enum: ['approved', 'rejected'],
    example: 'approved',
  })
  // `APPROVED` / `REJECTED` (what the admin sends) are accepted in any case.
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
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
