import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsISO8601, IsOptional, IsString, Min } from 'class-validator';
import { MaxLengthIfString } from '../../common/validation/max-length-if-string.decorator';
import {
  REVIEW_REASON_MAX,
  REVIEW_REASON_MIN,
  ReviewReason,
} from '../../common/validation/review-reason.decorator';
import { CERTIFICATE_IMPORT_COMMENT_MAX_LENGTH } from '../certificate-bulk-imports.types';

export class RejectCertificateImportDto {
  @ApiProperty({
    description: 'Motivo visible para que el miembro pueda corregir y reenviar',
    minLength: REVIEW_REASON_MIN,
    maxLength: REVIEW_REASON_MAX,
    example: 'La imagen no permite verificar la fecha de certificación.',
  })
  @ReviewReason()
  declare reason: string;
}

export class ApproveCertificateImportDto {
  @ApiPropertyOptional({
    description: 'Comentario opcional del revisor de Campo Local',
    maxLength: CERTIFICATE_IMPORT_COMMENT_MAX_LENGTH,
    example: 'Comprobante revisado contra certificado adjunto.',
  })
  @IsOptional()
  @IsString()
  @MaxLengthIfString(CERTIFICATE_IMPORT_COMMENT_MAX_LENGTH)
  comment?: string;

  @ApiPropertyOptional({
    description:
      'Inscripción operativa no investida del mismo usuario, clase y periodo. Confirma acreditar sobre esa fila.',
    example: 4001,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  reconcile_enrollment_id?: number;

  @ApiPropertyOptional({
    description:
      'modified_at de esa inscripción, en ISO-8601. Si cambió, la aprobación no escribe.',
    example: '2026-03-01T12:00:00.000Z',
  })
  @IsOptional()
  @IsISO8601()
  expected_modified_at?: string;
}
