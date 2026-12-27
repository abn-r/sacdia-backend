import { ApiProperty } from '@nestjs/swagger';
import { ReviewReason } from '../../common/validation/review-reason.decorator';

export class ReturnConsentDto {
  @ApiProperty({
    description: 'Por qué se devuelve la ficha; el tutor lo lee',
    example: 'La foto no es la ficha firmada',
    minLength: 5,
    maxLength: 500,
  })
  @ReviewReason()
  declare reason: string;
}
