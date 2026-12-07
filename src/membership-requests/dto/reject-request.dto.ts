import { ApiProperty } from '@nestjs/swagger';
import { ReviewReason } from '../../common/validation/review-reason.decorator';

export class RejectRequestDto {
  @ApiProperty({
    description: 'Motivo del rechazo',
    example: 'No se pudo verificar la identidad del solicitante',
    minLength: 5,
    maxLength: 500,
  })
  @ReviewReason()
  declare reason: string;
}
