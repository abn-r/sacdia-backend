import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Min,
} from 'class-validator';

/**
 * Partial update DTO for MaterialConfig.
 * CLABE: 18-digit string, no checksum in v1 (deferred to v1.1 per design A-open).
 */
export class UpdateConfigDto {
  @ApiPropertyOptional({
    description:
      'Use the Materiales override account instead of the field payment instructions. Needs bank_name, account_holder and an 18-digit CLABE after the update.',
  })
  @IsOptional()
  @IsBoolean()
  use_own_account?: boolean;

  @ApiPropertyOptional({
    description: 'Bank name (null clears it)',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  bank_name?: string | null;

  @ApiPropertyOptional({
    description: '18-digit CLABE number (null clears it)',
    nullable: true,
    example: '012345678901234567',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{18}$/, {
    message: 'bank_account_clabe must be exactly 18 digits',
  })
  bank_account_clabe?: string | null;

  @ApiPropertyOptional({
    description: 'Account holder name (null clears it)',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  account_holder?: string | null;

  @ApiPropertyOptional({
    description: 'Default shipping cost in centavos',
    minimum: 0,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  envio_centavos_default?: number;

  @ApiPropertyOptional({ description: 'Pickup address (if applicable)' })
  @IsOptional()
  @IsString()
  pickup_address?: string;

  @ApiPropertyOptional({
    description: 'Delivery options (JSON array)',
    type: 'array',
    items: { type: 'object' },
  })
  @IsOptional()
  @IsArray()
  delivery_options?: unknown[];
}
