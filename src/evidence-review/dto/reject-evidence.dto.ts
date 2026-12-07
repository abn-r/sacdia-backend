import { ReviewReason } from '../../common/validation/review-reason.decorator';
import { ApiProperty } from '@nestjs/swagger';

export class RejectEvidenceDto {
  @ApiProperty({
    description: 'Motivo del rechazo (obligatorio)',
    minLength: 5,
    maxLength: 500,
    example: 'La imagen no es legible. Por favor sube una foto más clara.',
  })
  @ReviewReason()
  declare reason: string;
}
