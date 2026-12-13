import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Response shape for GET /config and PATCH /config.
 * REQ-CFG-001, REQ-CFG-002
 */
export class ConfigDto {
  // bank_name / bank_account_clabe / account_holder carry the EFFECTIVE
  // collection account (override or the field payment instructions).
  @ApiProperty() declare local_field_id: number;
  @ApiPropertyOptional() bank_name?: string | null;
  @ApiPropertyOptional() bank_account_clabe?: string | null;
  @ApiPropertyOptional() account_holder?: string | null;
  @ApiPropertyOptional({
    description:
      'Where the effective bank account (bank_* fields) comes from; null when the field has none',
    enum: ['field', 'materials'],
    nullable: true,
  })
  account_source?: 'field' | 'materials' | null;
  @ApiPropertyOptional({
    description: 'The field uses its Materiales override account',
  })
  use_own_account?: boolean;
  @ApiProperty() declare envio_centavos_default: number;
  @ApiPropertyOptional() pickup_address?: string | null;
  @ApiProperty() declare delivery_options: unknown;
  @ApiPropertyOptional() updated_at?: Date | null;
}
