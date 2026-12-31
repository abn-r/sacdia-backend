import {
  IsArray,
  IsEnum,
  IsInt,
  Min,
  ArrayNotEmpty,
  ArrayMaxSize,
} from 'class-validator';
import { ReviewReason } from '../../common/validation/review-reason.decorator';
import { ApiProperty } from '@nestjs/swagger';
import type { EvidenceType } from './bulk-approve-evidence.dto';

export class BulkRejectEvidenceDto {
  @ApiProperty({
    description: 'IDs de los registros de evidencia a rechazar',
    type: [Number],
    example: [1, 2, 3],
  })
  @IsArray()
  @ArrayNotEmpty({ message: 'ids no puede estar vacío' })
  @ArrayMaxSize(200, {
    message: 'Se pueden rechazar un máximo de 200 registros a la vez',
  })
  @IsInt({ each: true })
  @Min(1, { each: true })
  declare ids: number[];

  @ApiProperty({
    description: 'Tipo de evidencia a rechazar en bloque',
    enum: ['class', 'honor'],
    example: 'class',
  })
  @IsEnum(['class', 'honor'], {
    message: 'type debe ser uno de: class, honor',
  })
  declare type: EvidenceType;

  @ApiProperty({
    description: 'Motivo del rechazo (obligatorio)',
    minLength: 5,
    maxLength: 500,
    example: 'Imágenes borrosas. Por favor sube evidencia más clara.',
  })
  @ReviewReason()
  declare reason: string;
}
