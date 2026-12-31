import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Min } from 'class-validator';

export class CollectionQueryDto {
  @ApiPropertyOptional({
    description: 'Narrow to one local field of the reach',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  local_field_id?: number;
}

export class CollectionLocalFieldDto {
  @ApiProperty() declare local_field_id: number;
  @ApiProperty() declare name: string;
  @ApiPropertyOptional({ nullable: true })
  abbreviation?: string | null;
}

export class CollectionAccountDto {
  @ApiProperty({ enum: ['field', 'materials'] })
  declare source: 'field' | 'materials';
  @ApiProperty() declare bank_name: string;
  @ApiProperty() declare account_holder: string;
  @ApiProperty({
    description: "Full CLABE only when viewer.can_configure, else '•••• 1234'",
  })
  declare clabe: string;
  @ApiPropertyOptional({ nullable: true })
  updated_at?: string | null;
}

export class CollectionFieldAccountDto {
  @ApiPropertyOptional({ nullable: true }) bank_name?: string | null;
  @ApiPropertyOptional({ nullable: true }) account_holder?: string | null;
  @ApiPropertyOptional({ nullable: true }) clabe_masked?: string | null;
  @ApiPropertyOptional({
    nullable: true,
    description:
      'Digits of the field CLABE in full; only for actors who can configure the field, null otherwise',
  })
  clabe?: string | null;
  @ApiProperty({
    description:
      'Active, with bank name, holder and a CLABE of exactly 18 digits',
  })
  declare usable: boolean;
  @ApiProperty() declare updated_at: string;
}

export class CollectionMaterialsAccountDto {
  @ApiPropertyOptional({ nullable: true }) bank_name?: string | null;
  @ApiPropertyOptional({ nullable: true }) account_holder?: string | null;
  @ApiPropertyOptional({ nullable: true }) clabe?: string | null;
}

export class CollectionViewerDto {
  @ApiProperty({
    description: 'materiales:configure AND operates this local field',
  })
  declare can_configure: boolean;
}

export class CollectionItemDto {
  @ApiProperty({ type: CollectionLocalFieldDto })
  declare local_field: CollectionLocalFieldDto;
  @ApiProperty({ enum: ['ready', 'missing'] })
  declare account_status: 'ready' | 'missing';
  @ApiPropertyOptional({ type: CollectionAccountDto, nullable: true })
  account?: CollectionAccountDto | null;
  @ApiPropertyOptional({ type: CollectionFieldAccountDto, nullable: true })
  field_account?: CollectionFieldAccountDto | null;
  @ApiPropertyOptional({
    type: CollectionMaterialsAccountDto,
    nullable: true,
    description: 'Override account; only for actors who can configure',
  })
  materials_account?: CollectionMaterialsAccountDto | null;
  @ApiProperty() declare use_own_account: boolean;
  @ApiProperty() declare envio_centavos_default: number;
  @ApiProperty({
    description:
      'Orders of the field still in review (they copy the account when approved)',
  })
  declare orders_in_review: number;
  @ApiPropertyOptional({ nullable: true }) pickup_address?: string | null;
  @ApiPropertyOptional({ nullable: true }) updated_at?: string | null;
  @ApiProperty({ type: CollectionViewerDto })
  declare viewer: CollectionViewerDto;
}
