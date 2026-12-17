import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export class ApproveServiceCredentialDto {
  @ApiPropertyOptional({
    example: '2028-12-31',
    description:
      'Ignorado. La vigencia la fija el año eclesiástico en curso al aprobar (vence el último día de ese año). Se acepta solo para versiones instaladas de la app.',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  expires_at?: string;
}

export class RejectServiceCredentialDto {
  @ApiProperty({ minLength: 5, maxLength: 500 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason!: string;
}
