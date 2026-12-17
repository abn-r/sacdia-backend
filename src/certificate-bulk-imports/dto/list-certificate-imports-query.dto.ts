import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { MaxLengthIfString } from '../../common/validation/max-length-if-string.decorator';

export const CERTIFICATE_IMPORT_TABS = ['decide', 'member', 'done'] as const;
export type CertificateImportTab = (typeof CERTIFICATE_IMPORT_TABS)[number];

export class ListCertificateImportsQueryDto {
  @ApiPropertyOptional({ enum: CERTIFICATE_IMPORT_TABS, default: 'decide' })
  @IsOptional()
  @IsIn(CERTIFICATE_IMPORT_TABS)
  tab?: CertificateImportTab = 'decide';

  @ApiPropertyOptional({
    description:
      'Texto en nombre, apellidos o correo del miembro, nombre de especialidad o clase, o club. Cada palabra debe coincidir.',
    maxLength: 100,
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsOptional()
  @IsString()
  @MaxLengthIfString(100)
  search?: string;

  @ApiPropertyOptional({
    description:
      'Solo lo respetan los revisores globales; los demás lo ignoran.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  local_field_id?: number;

  @ApiPropertyOptional({ description: 'Tipo de club de la sección actual.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  club_type_id?: number;

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}
